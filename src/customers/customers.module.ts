import { Module } from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { TransfersService } from './transfers.service';

@Module({
  controllers: [CustomersController],
  providers: [CustomersService, AccountsService, TransfersService],
  exports: [CustomersService, AccountsService, TransfersService],
})
export class CustomersModule {}
