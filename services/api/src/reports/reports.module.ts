import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminReportsController,
  DriverReportsController,
  SellerReportsController,
} from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [SellerReportsController, DriverReportsController, AdminReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
