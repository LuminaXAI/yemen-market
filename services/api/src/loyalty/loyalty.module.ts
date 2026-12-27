import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminLoyaltyController,
  CustomerLoyaltyController,
} from './loyalty.controller';
import { LoyaltyService } from './loyalty.service';

/** الدفعة 39: ولاء ونقاط ومحفظة مكافآت — معطّلة/تجريبية افتراضياً. */
@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [CustomerLoyaltyController, AdminLoyaltyController],
  providers: [LoyaltyService],
  exports: [LoyaltyService],
})
export class LoyaltyModule {}
