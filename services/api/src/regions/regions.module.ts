import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { RegionsController } from './regions.controller';
import { RegionsAdminController } from './regions-admin.controller';
import { RegionsAdminService } from './regions-admin.service';
import { REGIONS_REPOSITORY, regionsRepositoryProvider } from './regions.repository';
import { RegionsService } from './regions.service';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [RegionsController, RegionsAdminController],
  providers: [RegionsService, RegionsAdminService, regionsRepositoryProvider()],
  exports: [RegionsService, REGIONS_REPOSITORY],
})
export class RegionsModule {}
