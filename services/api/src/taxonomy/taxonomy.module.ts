import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminTaxonomyController,
  SellerCategoryProposalsController,
} from './taxonomy.controller';
import { TaxonomyService } from './taxonomy.service';

/** الدفعة 38: تصنيفات شجرية ومرادفات بحث واقتراحات بائع. */
@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [AdminTaxonomyController, SellerCategoryProposalsController],
  providers: [TaxonomyService],
  exports: [TaxonomyService],
})
export class TaxonomyModule {}
