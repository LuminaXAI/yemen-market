import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminReferralsController,
  CustomerReferralsController,
} from './referrals.controller';
import { ReferralsService } from './referrals.service';

/** الدفعة 45: برنامج إحالات — معطّل/تجريبي افتراضياً موسوم. */
@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [CustomerReferralsController, AdminReferralsController],
  providers: [ReferralsService],
  exports: [ReferralsService],
})
export class ReferralsModule {}
