import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { PaymentsModule } from '../payments/payments.module';
import {
  AdminWalletController,
  CustomerWalletController,
  WalletReceiptContentController,
  WalletReceiptUploadController,
} from './wallet.controller';
import { WalletService } from './wallet.service';

/**
 * الدفعة 46: محفظة عميل نقدية داخلية معطّلة افتراضياً بنطاق
 * تجريبي موسوم؛ شحن بتحويل يدوي وإيصال خاص واعتماد بشري فقط.
 */
@Module({
  imports: [AuthModule, DatabaseModule, PaymentsModule],
  controllers: [
    CustomerWalletController,
    WalletReceiptUploadController,
    WalletReceiptContentController,
    AdminWalletController,
  ],
  providers: [WalletService],
  exports: [WalletService],
})
export class WalletModule {}
