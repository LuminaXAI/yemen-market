import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import {
  AdminOnboardingTrainingController,
  DriverOnboardingTrainingController,
  SellerOnboardingTrainingController,
} from './onboarding-training.controller';
import { OnboardingTrainingService } from './onboarding-training.service';

/** الدفعة 40: تهيئة بائع وسائق وتدريب تشغيلي — محتوى تجريبي موسوم. */
@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [
    SellerOnboardingTrainingController,
    DriverOnboardingTrainingController,
    AdminOnboardingTrainingController,
  ],
  providers: [OnboardingTrainingService],
  exports: [OnboardingTrainingService],
})
export class OnboardingTrainingModule {}
