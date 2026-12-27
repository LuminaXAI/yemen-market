import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { OfflineSyncController } from './offline-sync.controller';
import { OfflineSyncService } from './offline-sync.service';
import { WebPushController } from './web-push.controller';
import { WebPushService } from './web-push.service';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [OfflineSyncController, WebPushController],
  providers: [OfflineSyncService, WebPushService],
})
export class OfflineSyncModule {}
