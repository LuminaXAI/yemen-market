import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  ProductQuestionsController, PublicProductQuestionsController,
} from './product-questions.controller';
import { ProductQuestionsService } from './product-questions.service';

/** الدفعة 56: أسئلة المنتج قبل الشراء وإجابات البائع فوق PostgreSQL. */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [PublicProductQuestionsController, ProductQuestionsController],
  providers: [ProductQuestionsService],
})
export class ProductQuestionsModule {}
