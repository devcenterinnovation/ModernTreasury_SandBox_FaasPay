import {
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
