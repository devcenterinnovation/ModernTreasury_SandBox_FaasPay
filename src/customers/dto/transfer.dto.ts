import { IsInt, IsPositive, IsUUID, Max, Min } from 'class-validator';

export class CreateTransferDto {
  @IsUUID('4')
  fromAccountId!: string;

  @IsUUID('4')
  toAccountId!: string;

  /** Minor units: 10000 = $100.00 */
  @IsInt()
  @IsPositive()
  @Max(Number.MAX_SAFE_INTEGER)
  amount!: number;
}

export class FundAccountDto {
  /** Minor units, capped so a typo can't create a silly sandbox balance. */
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  amount!: number;
}
