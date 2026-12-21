import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../common/public.decorator';
import { AppConfig } from '../config/app-config.service';
import { verifyWebhookSignature } from './webhook-signature';
import { WebhooksService } from './webhooks.service';

interface WebhookBody {
  event?: unknown;
  data?: { id?: unknown };
}

@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);
  private readonly key: string;
  private readonly liveMode: boolean;

  constructor(
    private readonly webhooks: WebhooksService,
    config: AppConfig,
  ) {
    this.key = config.get('MT_WEBHOOK_KEY');
    this.liveMode = config.get('MT_LIVE_MODE');
  }

  @Public() // authenticated by HMAC signature instead of x-api-key
  @SkipThrottle()
  @Post('modern-treasury')
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-signature') signature: string | undefined,
    @Headers('x-webhook-id') webhookId: string | undefined,
    @Headers('x-topic') topic: string | undefined,
    @Headers('x-live-mode') liveModeHeader: string | undefined,
  ) {
    if (!req.rawBody || !verifyWebhookSignature(req.rawBody, signature, this.key)) {
      throw new UnauthorizedException('Invalid signature');
    }
    if (!webhookId || !topic) throw new BadRequestException('Missing X-Webhook-ID or X-Topic');

    const liveMode = liveModeHeader === 'true';
    if (liveMode !== this.liveMode) {
      // 200 so MT stops retrying; a sandbox event must never touch a live DB (or vice versa).
      this.logger.warn({ webhookId, liveMode }, 'live-mode mismatch; ignored');
      return { received: true, outcome: 'ignored' };
    }

    const body = req.body as WebhookBody;
    const outcome = await this.webhooks.handle({
      webhookId,
      topic,
      event: typeof body.event === 'string' ? body.event : 'unknown',
      liveMode,
      objectId: typeof body.data?.id === 'string' ? body.data.id : undefined,
    });
    return { received: true, outcome };
  }
}
