import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, isNull, or } from 'drizzle-orm';
import ModernTreasury from 'modern-treasury';
import { AppConfig } from '../config/app-config.service';
import { DB, type Database } from '../database/database.tokens';
import { accounts, type Account } from '../database/schema';
import { MODERN_TREASURY } from '../modern-treasury/modern-treasury.module';
import { internalAccountFields, isClientError } from '../modern-treasury/status-mapping';
import { CustomersService } from './customers.service';
import type { InternalAccountCreateParams } from 'modern-treasury/resources/internal-accounts/internal-accounts';

export interface BankDetails {
  accountNumber: string | null;
  routingNumber: string | null;
}

@Injectable()
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name);
  private readonly connectionId: string | undefined;
  private readonly liveMode: boolean;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(MODERN_TREASURY) private readonly mt: ModernTreasury,
    private readonly customers: CustomersService,
    config: AppConfig,
  ) {
    this.connectionId = config.get('MT_CONNECTION_ID');
    this.liveMode = config.get('MT_LIVE_MODE');
  }

  /** One account per (customer, currency). Idempotent; activation completes via webhook. */
  async create(customerId: string, currency: string): Promise<Account> {
    let customer = await this.customers.get(customerId);
    if (customer.kycStatus === 'pending') customer = await this.customers.sync(customerId);
    if (customer.kycStatus !== 'active' || !customer.mtLegalEntityId) {
      throw new ConflictException(
        `Customer KYC status is '${customer.kycStatus}'; accounts can only be opened once active`,
      );
    }

    const account = await this.findOrInsert(customerId, currency);
    if (account.mtInternalAccountId) return account;

    try {
      const ia = await this.mt.internalAccounts.create(
        {
          name: `FaaSPay ${currency} ${customerId.slice(0, 8)}`,
          // The SDK's union lags what connections support; MT validates and rejects with a 422.
          currency: currency as InternalAccountCreateParams['currency'],
          legal_entity_id: customer.mtLegalEntityId,
          external_id: account.id,
          metadata: { faaspay_customer_id: customerId, faaspay_account_id: account.id },
          ...(this.connectionId && { connection_id: this.connectionId }),
        },
        { idempotencyKey: `faaspay-ia-${account.id}` },
      );
      const [updated] = await this.db
        .update(accounts)
        .set(internalAccountFields(ia))
        .where(eq(accounts.id, account.id))
        .returning();
      this.logger.log(
        { accountId: account.id, internalAccountId: ia.id },
        'internal account created',
      );
      return updated!;
    } catch (err) {
      if (isClientError(err)) {
        await this.db
          .delete(accounts)
          .where(and(eq(accounts.id, account.id), isNull(accounts.mtInternalAccountId)));
      }
      throw err;
    }
  }

  async get(id: string): Promise<Account> {
    const account = await this.db.query.accounts.findFirst({ where: eq(accounts.id, id) });
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  async listForCustomer(customerId: string): Promise<Account[]> {
    await this.customers.get(customerId); // 404 for unknown customer
    return this.db.query.accounts.findMany({ where: eq(accounts.customerId, customerId) });
  }

  /** Full numbers straight from MT — returned to the caller, never persisted or logged. */
  async bankDetails(id: string): Promise<BankDetails> {
    const account = await this.get(id);
    if (!account.mtInternalAccountId || account.status !== 'active') {
      throw new ConflictException('Bank details are available once the account is active');
    }
    const ia = await this.mt.internalAccounts.retrieve(account.mtInternalAccountId);
    return {
      accountNumber: ia.account_details[0]?.account_number ?? null,
      routingNumber: ia.routing_details[0]?.routing_number ?? null,
    };
  }

  async syncInternalAccount(internalAccountId: string): Promise<Account | undefined> {
    const ia = await this.mt.internalAccounts.retrieve(internalAccountId);
    const match = ia.external_id
      ? or(eq(accounts.mtInternalAccountId, ia.id), eq(accounts.id, ia.external_id))
      : eq(accounts.mtInternalAccountId, ia.id);
    const [updated] = await this.db
      .update(accounts)
      .set(internalAccountFields(ia))
      .where(match)
      .returning();
    if (!updated) {
      this.logger.warn(
        { internalAccountId },
        'internal account not owned by this service; ignored',
      );
    }
    return updated;
  }

  async balance(id: string) {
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

  private async findOrInsert(customerId: string, currency: string): Promise<Account> {
    const [inserted] = await this.db
      .insert(accounts)
      .values({ customerId, currency })
      .onConflictDoNothing({ target: [accounts.customerId, accounts.currency] })
      .returning();
    if (inserted) return inserted;
    const existing = await this.db.query.accounts.findFirst({
      where: and(eq(accounts.customerId, customerId), eq(accounts.currency, currency)),
    });
    if (!existing) throw new Error('account upsert race: row vanished');
    return existing;
  }
}
