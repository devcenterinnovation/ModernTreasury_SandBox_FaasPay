import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { CustomersService } from './customers.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { CreateIndividualCustomerDto } from './dto/create-individual-customer.dto';
import { CreateTransferDto, FundAccountDto } from './dto/transfer.dto';
import { TransfersService } from './transfers.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('v1')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly accounts: AccountsService,
    private readonly transfers: TransfersService,
  ) {}

  @Post('customers')
  createCustomer(@Body() dto: CreateIndividualCustomerDto) {
    return this.customers.createIndividual(dto);
  }

  @Get('customers/:id')
  getCustomer(@Param('id', uuid) id: string) {
    return this.customers.get(id);
  }

  /** Re-pulls KYC status from MT (fallback if a webhook was missed). */
  @Post('customers/:id/sync')
  @HttpCode(200)
  syncCustomer(@Param('id', uuid) id: string) {
    return this.customers.sync(id);
  }

  @Post('customers/:id/accounts')
  createAccount(@Param('id', uuid) id: string, @Body() dto: CreateAccountDto) {
    return this.accounts.create(id, dto.currency);
  }

  @Get('customers/:id/accounts')
  listAccounts(@Param('id', uuid) id: string) {
    return this.accounts.listForCustomer(id);
  }

  @Get('accounts/:id')
  getAccount(@Param('id', uuid) id: string) {
    return this.accounts.get(id);
  }

  @Get('accounts/:id/bank-details')
  @Header('Cache-Control', 'no-store')
  bankDetails(@Param('id', uuid) id: string) {
    return this.accounts.bankDetails(id);
  }

  @Get('accounts/:id/balance')
  @Header('Cache-Control', 'no-store')
  balance(@Param('id', uuid) id: string) {
    return this.accounts.balance(id);
  }

  @Post('accounts/:id/sandbox-fund')
  sandboxFund(@Param('id', uuid) id: string, @Body() dto: FundAccountDto) {
    return this.accounts.sandboxFund(id, dto.amount);
  }

  @Post('transfers')
  createTransfer(
    @Headers('idempotency-key') key: string | undefined,
    @Body() dto: CreateTransferDto,
  ) {
    if (!key || key.length < 16 || key.length > 128) {
      throw new BadRequestException('Idempotency-Key header is required (16-128 characters)');
    }
    return this.transfers.create(key, dto);
  }

  @Get('transfers/:id')
  getTransfer(@Param('id', uuid) id: string) {
    return this.transfers.get(id);
  }
}
