import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB, type Database } from '../database/database.tokens';
import { webhookEvents } from '../database/schema';
import { AccountsService } from '../customers/accounts.service';
import { CustomersService } from '../customers/customers.service';
import { TransfersService } from '../customers/transfers.service';

export interface IncomingWebhook {
  webhookId: string;
  topic: string;
  event: string;
  liveMode: boolean;
  objectId: string | undefined;
}

export type WebhookOutcome = 'processed' | 'duplicate' | 'ignored';

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly customers: CustomersService,
    private readonly accounts: AccountsService,
    private readonly transfers: TransfersService,
  ) {}

  /**
   * At-least-once delivery: dedupe on X-Webhook-ID. Handlers re-fetch the object from MT
   * instead of trusting the payload, so out-of-order or replayed events converge on the
   * current state. If a handler throws, processed_at stays null and MT's retry runs it again.
   */
  async handle(hook: IncomingWebhook): Promise<WebhookOutcome> {
    const [fresh] = await this.db
      .insert(webhookEvents)
      .values({
        webhookId: hook.webhookId,
        topic: hook.topic,
        event: hook.event,
        liveMode: hook.liveMode,
      })
      .onConflictDoNothing()
      .returning();

    if (!fresh) {
      const prior = await this.db.query.webhookEvents.findFirst({
        where: eq(webhookEvents.webhookId, hook.webhookId),
      });
      if (prior?.processedAt) return 'duplicate';
    }

    const outcome = await this.dispatch(hook);
    await this.db
      .update(webhookEvents)
      .set({ processedAt: new Date() })
      .where(eq(webhookEvents.webhookId, hook.webhookId));
    return outcome;
  }

  private async dispatch(hook: IncomingWebhook): Promise<WebhookOutcome> {
    if (!hook.objectId) return 'ignored';
    this.logger.log({ topic: hook.topic, event: hook.event, objectId: hook.objectId }, 'webhook');

    switch (hook.topic) {
      case 'legal_entity':
        await this.customers.syncLegalEntity(hook.objectId);
        return 'processed';
      case 'internal_account':
        await this.accounts.syncInternalAccount(hook.objectId);
        return 'processed';
      case 'payment_order':
        await this.transfers.syncPaymentOrder(hook.objectId);
        return 'processed';
      case 'incoming_payment_detail':
      case 'transaction':
        return 'ignored'; // balances are read live from MT
      default:
        return 'ignored';
    }
  }
}
