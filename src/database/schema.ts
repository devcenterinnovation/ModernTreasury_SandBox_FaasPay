import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * This service stores references and statuses only. Names, DOB, addresses and ID numbers
 * live in Modern Treasury (and FaaSPay's user DB) — never here.
 */

export const kycStatus = pgEnum('kyc_status', [
  'creating', // local row exists, MT legal entity not confirmed yet
  'pending',
  'active',
  'denied',
  'suspended',
]);

export const accountStatus = pgEnum('account_status', [
  'creating',
  'pending_activation',
  'active',
  'suspended',
  'pending_closure',
  'closed',
]);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const customers = pgTable('customers', {
  id: uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  /** FaaSPay user id — one MT legal entity per FaaSPay user. */
  externalRef: text('external_ref').notNull().unique(),
  mtLegalEntityId: text('mt_legal_entity_id').unique(),
  kycStatus: kycStatus('kyc_status').notNull().default('creating'),
  /** 'individual' or 'business': which MT legal entity shape was sent. */
  customerType: text('customer_type').notNull().default('individual'),
  ...timestamps,
});

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'restrict' }),
    currency: text('currency').notNull(),
    mtInternalAccountId: text('mt_internal_account_id').unique(),
    status: accountStatus('status').notNull().default('creating'),
    /** Masked only. Full numbers are fetched from MT on demand, never persisted. */
    accountNumberLast4: text('account_number_last4'),
    routingNumber: text('routing_number'),
    ...timestamps,
  },
  (t) => [unique('accounts_customer_currency_uq').on(t.customerId, t.currency)],
);

/** Dedup store for MT webhooks (at-least-once delivery; X-Webhook-ID is stable across retries). */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    webhookId: text('webhook_id').primaryKey(),
    topic: text('topic').notNull(),
    event: text('event').notNull(),
    liveMode: boolean('live_mode').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (t) => [
    index('webhook_events_unprocessed_idx')
      .on(t.receivedAt)
      .where(sql`processed_at IS NULL`),
  ],
);

export type Customer = typeof customers.$inferSelect;
export type Account = typeof accounts.$inferSelect;

export const transfers = pgTable(
  'transfers',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`gen_random_uuid()`),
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
