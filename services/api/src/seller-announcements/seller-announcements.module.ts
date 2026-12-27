import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminSellerAnnouncementsController,
  PublicSellerAnnouncementController,
  SellerAnnouncementsController,
} from './seller-announcements.controller';
import { SellerAnnouncementsService } from './seller-announcements.service';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [
    SellerAnnouncementsController,
    PublicSellerAnnouncementController,
    AdminSellerAnnouncementsController,
  ],
  providers: [SellerAnnouncementsService],
  exports: [SellerAnnouncementsService],
})
export class SellerAnnouncementsModule {}
