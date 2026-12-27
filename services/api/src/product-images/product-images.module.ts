import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ImageSigningService } from './image-signing';
import {
  AdminProductImagesController,
  ProductImageContentController,
  SellerProductImageOrderController,
  SellerProductImagesController,
  SignedUploadController,
} from './product-images.controller';
import { ProductImagesService } from './product-images.service';
import { LocalStorageAdapter, STORAGE_ADAPTER } from './storage.adapter';

@Module({
  imports: [AuthModule],
  controllers: [
    SellerProductImagesController,
    SignedUploadController,
    SellerProductImageOrderController,
    AdminProductImagesController,
    ProductImageContentController,
  ],
  providers: [
    ProductImagesService,
    ImageSigningService,
    { provide: STORAGE_ADAPTER, useFactory: () => new LocalStorageAdapter() },
  ],
  exports: [ProductImagesService, ImageSigningService, STORAGE_ADAPTER],
})
export class ProductImagesModule {}
