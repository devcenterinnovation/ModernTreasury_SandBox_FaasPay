import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { APIConnectionError, APIError } from 'modern-treasury';

/**
 * Maps Modern Treasury SDK errors to our API:
 * - MT 400/422 (bad KYC data) -> 422 with MT's message, so FaaSPay can show the user what to fix
 * - auth/permission/other MT failures -> 502; details are logged, not leaked to the caller
 */
@Catch(APIError)
export class ModernTreasuryExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ModernTreasury');

  catch(err: APIError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (err.status === 400 || err.status === 422) {
      res.status(HttpStatus.UNPROCESSABLE_ENTITY).json({
        statusCode: 422,
        error: 'ProviderValidationError',
        message: extractMessage(err.error) ?? 'Modern Treasury rejected the request',
      });
      return;
    }

    this.logger.error(
      { status: err.status, requestId: err.headers?.get?.('x-request-id') },
      err instanceof APIConnectionError ? 'MT unreachable' : 'MT request failed',
    );
    res.status(HttpStatus.BAD_GATEWAY).json({
      statusCode: 502,
      error: 'ProviderError',
      message: 'Upstream provider error, safe to retry',
    });
  }
}

function extractMessage(body: unknown): string | undefined {
  if (body && typeof body === 'object' && 'errors' in body) {
    const errors = (body as { errors?: { message?: unknown } }).errors;
    if (typeof errors?.message === 'string') return errors.message;
  }
  return undefined;
}
