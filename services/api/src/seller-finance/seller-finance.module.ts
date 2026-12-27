import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { SellerFinanceController } from './seller-finance.controller';
import { SellerFinanceService } from './seller-finance.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule],
  controllers: [SellerFinanceController],
  providers: [SellerFinanceService],
  exports: [SellerFinanceService],
})
export class SellerFinanceModule {}
