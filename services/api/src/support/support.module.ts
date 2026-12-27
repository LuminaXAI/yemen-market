import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { LocalStorageAdapter } from '../product-images/storage.adapter';
import {
  SignedSupportUploadController, SupportAttachmentContentController,
  SupportController,
} from './support.controller';
import { SupportSigningService } from './support-signing';
import { SUPPORT_STORAGE_ADAPTER, SupportService } from './support.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule],
  controllers: [
    SupportController,
    SignedSupportUploadController,
    SupportAttachmentContentController,
  ],
  providers: [
    SupportService,
    SupportSigningService,
    {
      provide: SUPPORT_STORAGE_ADAPTER,
      useFactory: () =>
        new LocalStorageAdapter('SUPPORT_STORAGE_DIR', 'support'),
    },
  ],
  exports: [SupportService],
})
export class SupportModule {}
