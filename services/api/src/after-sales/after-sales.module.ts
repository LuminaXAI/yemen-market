import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { LocalStorageAdapter } from '../product-images/storage.adapter';
import {
  AfterSalesController,
  EvidenceContentController,
  PublicReviewsController,
  SignedEvidenceUploadController,
} from './after-sales.controller';
import { AfterSalesService, EVIDENCE_STORAGE_ADAPTER } from './after-sales.service';
import { EvidenceSigningService } from './evidence-signing';
import { ReturnPickupService } from './return-pickup.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule],
  controllers: [
    PublicReviewsController,
    AfterSalesController,
    SignedEvidenceUploadController,
    EvidenceContentController,
  ],
  providers: [
    AfterSalesService,
    ReturnPickupService,
    EvidenceSigningService,
    {
      provide: EVIDENCE_STORAGE_ADAPTER,
      useFactory: () =>
        new LocalStorageAdapter('EVIDENCE_STORAGE_DIR', 'evidence'),
    },
  ],
  exports: [AfterSalesService, ReturnPickupService],
})
export class AfterSalesModule {}
