import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CheckoutModule } from '../checkout/checkout.module';
import { DatabaseModule } from '../database/database.module';
import { ProductImagesModule } from '../product-images/product-images.module';
import {
  SavedListsController,
  SharedSavedListsController,
} from './saved-lists.controller';
import { SavedListsService } from './saved-lists.service';

@Module({
  imports: [DatabaseModule, AuthModule, CheckoutModule, ProductImagesModule],
  controllers: [SavedListsController, SharedSavedListsController],
  providers: [SavedListsService],
})
export class SavedListsModule {}
