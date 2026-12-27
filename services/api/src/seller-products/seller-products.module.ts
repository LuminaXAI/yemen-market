import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import {
  AdminProductsController,
  SellerProductsController,
} from './seller-products.controller';
import { ProductImagesModule } from '../product-images/product-images.module';
import { SellerProductsService } from './seller-products.service';

@Module({
  imports: [CatalogModule, AuthModule, ProductImagesModule],
  controllers: [SellerProductsController, AdminProductsController],
  providers: [SellerProductsService],
  exports: [SellerProductsService],
})
export class SellerProductsModule {}
