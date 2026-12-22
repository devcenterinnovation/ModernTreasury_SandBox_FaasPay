import { Body, Controller, Post } from '@nestjs/common';
import { BusinessesService } from './businesses.service';
import { CreateBusinessDto } from './dto/create-business.dto';

@Controller('v1/businesses')
export class BusinessesController {
  constructor(private readonly businesses: BusinessesService) {}

  /** Creates the MT business legal entity with its owners and control person (KYB). */
  @Post()
  create(@Body() dto: CreateBusinessDto) {
    return this.businesses.create(dto);
  }
}
