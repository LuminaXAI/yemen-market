import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { DeliveryModule } from '../delivery/delivery.module';
import { PrismaSellerOnboardingRepository } from './prisma-seller-onboarding.repository';
import {
  AdminSellerApplicationsController,
  SellerApplicationsController,
} from './seller-onboarding.controller';
import { SELLER_ONBOARDING_REPOSITORY } from './seller-onboarding.repository';
import { SellerOnboardingService } from './seller-onboarding.service';

@Module({
  imports: [AuthModule, DatabaseModule, DeliveryModule],
  controllers: [
    SellerApplicationsController,
    AdminSellerApplicationsController,
  ],
  providers: [
    SellerOnboardingService,
    {
      provide: SELLER_ONBOARDING_REPOSITORY,
      useFactory: (prisma: PrismaService) =>
        new PrismaSellerOnboardingRepository(prisma),
      inject: [PrismaService],
    },
  ],
  exports: [SellerOnboardingService, SELLER_ONBOARDING_REPOSITORY],
})
export class SellerOnboardingModule {}
