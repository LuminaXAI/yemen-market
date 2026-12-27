import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryWindowController } from './delivery-window.controller';
import { DeliveryWindowService } from './delivery-window.service';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [DeliveryWindowController],
  providers: [DeliveryWindowService],
  exports: [DeliveryWindowService],
})
export class DeliveryWindowModule {}
