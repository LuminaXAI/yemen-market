import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { StoreFollowsController } from './store-follows.controller';
import { StoreFollowsService } from './store-follows.service';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [StoreFollowsController],
  providers: [StoreFollowsService],
})
export class StoreFollowsModule {}
