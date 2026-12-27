import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { StockCountController } from './stock-count.controller';
import { StockCountService } from './stock-count.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule],
  controllers: [StockCountController],
  providers: [StockCountService],
})
export class StockCountModule {}
