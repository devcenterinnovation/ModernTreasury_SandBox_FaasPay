import { Global, Module } from '@nestjs/common';
import ModernTreasury from 'modern-treasury';
import { AppConfig } from '../config/app-config.service';

export const MODERN_TREASURY = Symbol('MODERN_TREASURY');

@Global()
@Module({
  providers: [
    {
      provide: MODERN_TREASURY,
      inject: [AppConfig],
      useFactory: (config: AppConfig) =>
        new ModernTreasury({
          organizationID: config.get('MT_ORGANIZATION_ID'),
          apiKey: config.get('MT_API_KEY'),
          webhookKey: config.get('MT_WEBHOOK_KEY'),
          // Explicit so the SDK never silently picks up MODERN_TREASURY_BASE_URL from the shell.
          baseURL: config.get('MT_BASE_URL') ?? 'https://app.moderntreasury.com',
          maxRetries: 2, // safe: every mutating call we make carries an Idempotency-Key
          timeout: 20_000,
        }),
    },
  ],
  exports: [MODERN_TREASURY],
})
export class ModernTreasuryModule {}
