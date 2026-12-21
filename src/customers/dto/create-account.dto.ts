import { Matches } from 'class-validator';

/**
 * Format-only check: uppercase ISO 4217 code (USD, EUR, GBP…) or a stablecoin ticker (USDC, PYUSD).
 * Which currencies can actually be opened depends on the MT connection (PSP vs. a partner bank),
 * so MT is the source of truth — an unsupported currency comes back as MT's 422, passed through.
 */
export class CreateAccountDto {
  @Matches(/^[A-Z]{3,5}$/, {
    message: 'currency must be an uppercase ISO 4217 code (e.g. USD, EUR) or stablecoin ticker',
  })
  currency!: string;
}
