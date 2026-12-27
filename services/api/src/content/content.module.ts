import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminContentController,
  ConsentsController,
  PublicContentController,
} from './content.controller';
import { ConsentsService } from './consents.service';
import { ContentService } from './content.service';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PublicContentController, AdminContentController, ConsentsController],
  providers: [ContentService, ConsentsService],
  exports: [ContentService, ConsentsService],
})
export class ContentModule {}
