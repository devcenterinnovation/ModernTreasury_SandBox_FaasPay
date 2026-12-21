#!/usr/bin/env python3
"""Adds balance, sandbox funding and book transfers to faaspay-mt-onboarding."""
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

root = Path.cwd()
pkg = root / "package.json"
if not pkg.exists() or "faaspay-mt-onboarding" not in pkg.read_text():
    sys.exit("Run this from the faaspay-mt-onboarding project root.")
if (root / "src/customers/transfers.service.ts").exists():
    sys.exit("Already applied (src/customers/transfers.service.ts exists).")


def read(p):
    return (root / p).read_text()


def add_named_imports(src, module, names):
    pat = re.compile(r"import \{([^}]*)\} from '" + re.escape(module) + r"';")
    m = pat.search(src)
    if not m:
        sys.exit(f"import from {module} not found")
    have = [n.strip() for n in m.group(1).split(",") if n.strip()]
    merged = sorted(set(have) | set(names), key=str.lower)
    new = "import { " + ", ".join(merged) + " } from '" + module + "';"
    return src[: m.start()] + new + src[m.end():]


def replace_once(src, old, new, label):
    if src.count(old) != 1:
        sys.exit(f"anchor not found exactly once: {label}")
    return src.replace(old, new)


# ---------- new files ----------

DTO = r'''import { IsInt, IsPositive, IsUUID, Max, Min } from 'class-validator';

export class CreateTransferDto {
  @IsUUID('4')
  fromAccountId!: string;

  @IsUUID('4')
  toAccountId!: string;

  /** Minor units: 10000 = $100.00 */
  @IsInt()
  @IsPositive()
  @Max(Number.MAX_SAFE_INTEGER)
  amount!: number;
}

export class FundAccountDto {
  /** Minor units, capped so a typo can't create a silly sandbox balance. */
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  amount!: number;
}
'''

TRANSFERS_SERVICE = r'''import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { eq, or } from 'drizzle-orm';
import ModernTreasury from 'modern-treasury';
import type { PaymentOrderCreateParams } from 'modern-treasury/resources/payment-orders/payment-orders';
import { DB, type Database } from '../database/database.tokens';
import { accounts, transfers, type Transfer } from '../database/schema';
import { MODERN_TREASURY } from '../modern-treasury/modern-treasury.module';
import { isClientError } from '../modern-treasury/status-mapping';
import type { CreateTransferDto } from './dto/transfer.dto';

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(MODERN_TREASURY) private readonly mt: ModernTreasury,
  ) {}

  /** Book transfer between two FaaSPay accounts. Safe to retry with the same idempotency key. */
  async create(idempotencyKey: string, dto: CreateTransferDto): Promise<Transfer> {
    if (dto.fromAccountId === dto.toAccountId) {
      throw new BadRequestException('Source and destination must be different accounts');
    }
    const [from, to] = await Promise.all([
      this.account(dto.fromAccountId),
      this.account(dto.toAccountId),
    ]);
    for (const a of [from, to]) {
      if (a.status !== 'active' || !a.mtInternalAccountId) {
        throw new ConflictException(`Account ${a.id} is not active`);
      }
    }
    if (from.currency !== to.currency) {
      throw new BadRequestException('Book transfers need both accounts in the same currency');
    }

    const [inserted] = await this.db
      .insert(transfers)
      .values({
        idempotencyKey,
        fromAccountId: from.id,
        toAccountId: to.id,
        amountMinor: dto.amount,
        currency: from.currency,
      })
      .onConflictDoNothing({ target: transfers.idempotencyKey })
      .returning();

    let row = inserted;
    if (!row) {
      row = await this.db.query.transfers.findFirst({
        where: eq(transfers.idempotencyKey, idempotencyKey),
      });
      if (!row) throw new Error('transfer upsert race: row vanished');
      const same =
        row.fromAccountId === from.id &&
        row.toAccountId === to.id &&
        row.amountMinor === dto.amount;
      if (!same) {
        throw new ConflictException('Idempotency-Key was already used with different details');
      }
      if (row.mtPaymentOrderId) return row;
      // An earlier attempt died before MT answered. Fall through: MT's own idempotency key
      // below returns the original order if it was in fact created.
    }

    try {
      const po = await this.mt.paymentOrders.create(
        {
          type: 'book',
          direction: 'credit',
          amount: dto.amount,
          currency: row.currency as PaymentOrderCreateParams['currency'],
          originating_account_id: from.mtInternalAccountId!,
          receiving_account_id: to.mtInternalAccountId!,
          remittance_information: 'FaaSPay transfer',
          metadata: { faaspay_transfer_id: row.id },
        },
        { idempotencyKey: `faaspay-po-${row.id}` },
      );
      const [updated] = await this.db
        .update(transfers)
        .set({ mtPaymentOrderId: po.id, status: po.status })
        .where(eq(transfers.id, row.id))
        .returning();
      this.logger.log({ transferId: row.id, paymentOrderId: po.id }, 'book transfer created');
      return updated!;
    } catch (err) {
      if (isClientError(err)) {
        // MT rejected it, so nothing exists upstream. Free the key so the caller can resubmit.
        await this.db.delete(transfers).where(eq(transfers.id, row.id));
      }
      throw err;
    }
  }

  async get(id: string): Promise<Transfer> {
    const t = await this.db.query.transfers.findFirst({ where: eq(transfers.id, id) });
    if (!t) throw new NotFoundException('Transfer not found');
    return t;
  }

  /** Webhook handler: re-fetch the payment order and store its current status. */
  async syncPaymentOrder(paymentOrderId: string): Promise<Transfer | undefined> {
    const po = await this.mt.paymentOrders.retrieve(paymentOrderId);
    const ourId = (po.metadata as Record<string, string> | null)?.faaspay_transfer_id;
    const match = ourId
      ? or(eq(transfers.mtPaymentOrderId, po.id), eq(transfers.id, ourId))
      : eq(transfers.mtPaymentOrderId, po.id);
    const [updated] = await this.db
      .update(transfers)
      .set({ mtPaymentOrderId: po.id, status: po.status })
      .where(match)
      .returning();
    if (!updated) {
      this.logger.warn({ paymentOrderId }, 'payment order not owned by this service; ignored');
    }
    return updated;
  }

  private async account(id: string) {
    const a = await this.db.query.accounts.findFirst({ where: eq(accounts.id, id) });
    if (!a) throw new NotFoundException(`Account ${id} not found`);
    return a;
  }
}
'''

# ---------- additions to existing files ----------

SCHEMA_ADD = r'''export const transfers = pgTable(
  'transfers',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** Caller-supplied Idempotency-Key: the same key always means the same transfer. */
    idempotencyKey: text('idempotency_key').notNull().unique(),
    fromAccountId: uuid('from_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    toAccountId: uuid('to_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    mtPaymentOrderId: text('mt_payment_order_id').unique(),
    /** MT's payment order status as last synced: processing, completed, failed, ... */
    status: text('status').notNull().default('creating'),
    ...timestamps,
  },
  (t) => [
    check('transfers_amount_positive', sql`${t.amountMinor} > 0`),
    check('transfers_distinct_accounts', sql`${t.fromAccountId} <> ${t.toAccountId}`),
  ],
);

export type Transfer = typeof transfers.$inferSelect;
'''

ACCOUNT_METHODS = r'''  async balance(id: string) {
    const account = await this.get(id);
    if (!account.mtInternalAccountId) {
      throw new ConflictException('Account is not open at MT yet');
    }
    const report = await this.mt.internalAccounts.balanceReports.retrieve('latest', {
      internal_account_id: account.mtInternalAccountId,
    });
    const by = (type: string) => report.balances.find((b) => b.balance_type === type)?.amount ?? 0;
    return {
      currency: account.currency,
      availableMinor: by('current_available'),
      ledgerMinor: by('current_ledger'),
      pendingInflowsMinor: by('current_pending_inflows'),
      pendingOutflowsMinor: by('current_pending_outflows'),
    };
  }

  /** Sandbox only: credits the account as if an outside wire arrived. */
  async sandboxFund(id: string, amountMinor: number) {
    if (this.liveMode) throw new ForbiddenException('Sandbox funding is disabled in live mode');
    const account = await this.get(id);
    if (account.status !== 'active' || !account.mtInternalAccountId) {
      throw new ConflictException('Account must be active before it can be funded');
    }
    const ipd = await this.mt.incomingPaymentDetails.createAsync({
      type: 'wire',
      direction: 'credit',
      amount: amountMinor,
      internal_account_id: account.mtInternalAccountId,
    });
    return { incomingPaymentDetailId: ipd.id, status: ipd.status };
  }
'''

CONTROLLER_METHODS = r'''  @Get('accounts/:id/balance')
  @Header('Cache-Control', 'no-store')
  balance(@Param('id', uuid) id: string) {
    return this.accounts.balance(id);
  }

  @Post('accounts/:id/sandbox-fund')
  sandboxFund(@Param('id', uuid) id: string, @Body() dto: FundAccountDto) {
    return this.accounts.sandboxFund(id, dto.amount);
  }

  @Post('transfers')
  createTransfer(
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: CreateTransferDto,
  ) {
    if (!key || key.length < 16 || key.length > 128) {
      throw new BadRequestException('Idempotency-Key header is required (16-128 characters)');
    }
    return this.transfers.create(key, dto);
  }

  @Get('transfers/:id')
  getTransfer(@Param('id', uuid) id: string) {
    return this.transfers.get(id);
  }
'''

# ---------- compute every edit in memory first ----------

edits = {}

s = read("src/database/schema.ts")
s = add_named_imports(s, "drizzle-orm/pg-core", ["bigint", "check"])
edits["src/database/schema.ts"] = s.rstrip("\n") + "\n\n" + SCHEMA_ADD

a = read("src/customers/accounts.service.ts")
a = add_named_imports(a, "@nestjs/common", ["ForbiddenException"])
a = replace_once(a, "  private readonly connectionId: string | undefined;\n",
                 "  private readonly connectionId: string | undefined;\n  private readonly liveMode: boolean;\n",
                 "accounts: connectionId field")
a = replace_once(a, "    this.connectionId = config.get('MT_CONNECTION_ID');\n",
                 "    this.connectionId = config.get('MT_CONNECTION_ID');\n    this.liveMode = config.get('MT_LIVE_MODE');\n",
                 "accounts: constructor")
a = replace_once(a, "  private async findOrInsert(",
                 ACCOUNT_METHODS + "\n  private async findOrInsert(", "accounts: findOrInsert")
edits["src/customers/accounts.service.ts"] = a

c = read("src/customers/customers.controller.ts")
c = add_named_imports(c, "@nestjs/common", ["BadRequestException", "Headers"])
dto_line = "import { CreateIndividualCustomerDto } from './dto/create-individual-customer.dto';\n"
c = replace_once(c, dto_line,
                 dto_line + "import { CreateTransferDto, FundAccountDto } from './dto/transfer.dto';\n"
                 "import { TransfersService } from './transfers.service';\n", "controller: imports")
c = replace_once(c, "    private readonly accounts: AccountsService,\n",
                 "    private readonly accounts: AccountsService,\n"
                 "    private readonly transfers: TransfersService,\n", "controller: constructor")
end = c.rstrip().rfind("}")
edits["src/customers/customers.controller.ts"] = (
    c[:end].rstrip("\n") + "\n\n" + CONTROLLER_METHODS + "}\n"
)

m = read("src/customers/customers.module.ts")
m = replace_once(m, "import { CustomersService } from './customers.service';\n",
                 "import { CustomersService } from './customers.service';\n"
                 "import { TransfersService } from './transfers.service';\n", "module: import")
if m.count("CustomersService, AccountsService]") != 2:
    sys.exit("anchor not found twice: module providers/exports")
edits["src/customers/customers.module.ts"] = m.replace(
    "CustomersService, AccountsService]", "CustomersService, AccountsService, TransfersService]")

w = read("src/webhooks/webhooks.service.ts")
w = replace_once(w, "import { CustomersService } from '../customers/customers.service';\n",
                 "import { CustomersService } from '../customers/customers.service';\n"
                 "import { TransfersService } from '../customers/transfers.service';\n", "webhooks: import")
w = replace_once(w, "    private readonly accounts: AccountsService,\n",
                 "    private readonly accounts: AccountsService,\n"
                 "    private readonly transfers: TransfersService,\n", "webhooks: constructor")
w = replace_once(w, "      default:\n        return 'ignored';",
                 "      case 'payment_order':\n"
                 "        await this.transfers.syncPaymentOrder(hook.objectId);\n"
                 "        return 'processed';\n"
                 "      case 'incoming_payment_detail':\n"
                 "      case 'transaction':\n"
                 "        return 'ignored'; // balances are read live from MT\n"
                 "      default:\n        return 'ignored';", "webhooks: dispatch")
edits["src/webhooks/webhooks.service.ts"] = w

new_files = {
    "src/customers/dto/transfer.dto.ts": DTO,
    "src/customers/transfers.service.ts": TRANSFERS_SERVICE,
}

# ---------- all anchors matched: back up and write ----------

backup = root / ".patch-backup" / time.strftime("transfers-%Y%m%d-%H%M%S")
for rel in edits:
    (backup / rel).parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(root / rel, backup / rel)
for rel, content in {**edits, **new_files}.items():
    (root / rel).write_text(content)
    print(("updated  " if rel in edits else "created  ") + rel)

subprocess.run(["npx", "prettier", "--write", *edits, *new_files], cwd=root)
print(f"\nBackups in {backup}")
print("Next:\n  npx tsc --noEmit && npx eslint .\n  npm run db:generate && npm run db:migrate\n"
      "  then subscribe the MT webhook endpoint to the payment_order topic and restart npm run dev")