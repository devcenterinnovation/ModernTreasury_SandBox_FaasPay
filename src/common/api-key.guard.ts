import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppConfig } from '../config/app-config.service';
import { IS_PUBLIC } from './public.decorator';
import { safeEqual } from './safe-equal';

/**
 * Service-to-service auth: only FaaSPay's main backend calls this service.
 * Registered globally, so every route is protected unless explicitly marked @Public().
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly keys: string[];

  constructor(
    private readonly reflector: Reflector,
    config: AppConfig,
  ) {
    this.keys = config.get('INTERNAL_API_KEYS');
  }

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const provided = ctx.switchToHttp().getRequest<Request>().header('x-api-key');
    // Check every key (no early exit) so timing doesn't reveal which key matched.
    const ok =
      typeof provided === 'string' &&
      this.keys.reduce((acc, key) => safeEqual(provided, key) || acc, false);
    if (!ok) throw new UnauthorizedException();
    return true;
  }
}
