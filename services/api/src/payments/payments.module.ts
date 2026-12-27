import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { LocalStorageAdapter } from '../product-images/storage.adapter';
import { PaymentSigningService } from './payment-signing';
import {
  PaymentsController,
  ReceiptContentController,
  SignedReceiptUploadController,
} from './payments.controller';
import { PaymentsService, RECEIPT_STORAGE_ADAPTER } from './payments.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule],
  controllers: [
    PaymentsController,
    SignedReceiptUploadController,
    ReceiptContentController,
  ],
  providers: [
    PaymentsService,
    PaymentSigningService,
    {
      provide: RECEIPT_STORAGE_ADAPTER,
      useFactory: () =>
        new LocalStorageAdapter(
          'PAYMENT_RECEIPT_STORAGE_DIR',
          'payment-receipts',
        ),
    },
  ],
  exports: [PaymentsService, PaymentSigningService, RECEIPT_STORAGE_ADAPTER],
})
export class PaymentsModule {}
