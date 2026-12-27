import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { ProductImagesModule } from '../product-images/product-images.module';
import {
  AdminInventoryController,
  SellerInventoryController,
} from './inventory.controller';
import { InventoryService } from './inventory.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule, ProductImagesModule],
  controllers: [SellerInventoryController, AdminInventoryController],
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
