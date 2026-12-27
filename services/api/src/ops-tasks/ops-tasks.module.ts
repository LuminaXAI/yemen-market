import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { OpsTasksController } from './ops-tasks.controller';
import { OpsTasksService } from './ops-tasks.service';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [OpsTasksController],
  providers: [OpsTasksService],
  exports: [OpsTasksService],
})
export class OpsTasksModule {}
