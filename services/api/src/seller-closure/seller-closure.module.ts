import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { SellerClosureController } from './seller-closure.controller';
import { SellerClosureService } from './seller-closure.service';

/** الدفعة 55: إغلاق متجر البائع المؤقت فوق PostgreSQL. */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [SellerClosureController],
  providers: [SellerClosureService],
  exports: [SellerClosureService],
})
export class SellerClosureModule {}
