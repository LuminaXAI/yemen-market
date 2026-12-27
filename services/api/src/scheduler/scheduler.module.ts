import { Module } from '@nestjs/common';
import { AccountSecurityModule } from '../account-security/account-security.module';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { OpsTasksModule } from '../ops-tasks/ops-tasks.module';
import { OpsModule } from '../ops/ops.module';
import { PaymentsModule } from '../payments/payments.module';
import { ProductImagesModule } from '../product-images/product-images.module';
import { RiskModule } from '../risk/risk.module';
import { SupportModule } from '../support/support.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { SellerAnnouncementsModule } from '../seller-announcements/seller-announcements.module';
import { DeliveryWindowModule } from '../delivery-window/delivery-window.module';
import { DriverAvailabilityModule } from '../driver-availability/driver-availability.module';
import { SellerClosureModule } from '../seller-closure/seller-closure.module';
import { SchedulerController } from './scheduler.controller';
import { SchedulerService } from './scheduler.service';

/**
 * الدفعة 37: جدولة أعمال داخلية آمنة فوق خدمات قائمة مختبرة؛
 * لا خدمة جديدة تكرر منطقاً قائماً ولا عمل مالي تلقائي.
 */
@Module({
  imports: [
    AuthModule,
    DatabaseModule,
    DeliveryModule,
    OpsTasksModule,
    SupportModule,
    RiskModule,
    OpsModule,
    ProductImagesModule,
    PaymentsModule,
    AccountSecurityModule,
    LoyaltyModule,
    SellerAnnouncementsModule,
    DeliveryWindowModule,
    DriverAvailabilityModule,
    SellerClosureModule,
  ],
  controllers: [SchedulerController],
  providers: [SchedulerService],
  exports: [SchedulerService],
})
export class SchedulerModule {}
