import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import {
  AdminDriverAvailabilityController,
  DriverAvailabilityController,
} from './driver-availability.controller';
import { DriverAvailabilityService } from './driver-availability.service';

@Module({
  imports: [DatabaseModule, AuthModule, DeliveryModule],
  controllers: [
    DriverAvailabilityController,
    AdminDriverAvailabilityController,
  ],
  providers: [DriverAvailabilityService],
  exports: [DriverAvailabilityService],
})
export class DriverAvailabilityModule {}
