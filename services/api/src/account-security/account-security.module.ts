import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AccountSecurityController, AdminAccountSecurityController,
} from './account-security.controller';
import { AccountSecurityService } from './account-security.service';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [AccountSecurityController, AdminAccountSecurityController],
  providers: [AccountSecurityService],
  exports: [AccountSecurityService],
})
export class AccountSecurityModule {}
