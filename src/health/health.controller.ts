import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Sql } from 'postgres';
import { Public } from '../common/public.decorator';
import { PG } from '../database/database.tokens';

@Controller('health')
export class HealthController {
  constructor(@Inject(PG) private readonly sql: Sql) {}

  @Public()
  @SkipThrottle()
  @Get()
  async check() {
    try {
      await this.sql`select 1`;
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException({ status: 'degraded', db: 'unreachable' });
    }
  }
}
