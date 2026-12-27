import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import {
  DELIVERY_REPOSITORY, DeliveryRepository,
} from '../delivery/delivery.repository';
import { PrismaDeliveryRepository } from '../delivery/prisma-delivery.repository';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/**
 * مركز الإشعارات مستقل عن وحدة التوصيل (مستودع Outbox نفسه بلا
 * حالة، نسخة مصنع ثانية آمنة) حتى تستورده وحدة التوصيل بلا دورة
 * وتبقى مسارات /notifications متاحة أينما استُوردت.
 */
@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    {
      provide: DELIVERY_REPOSITORY,
      useFactory: (prisma: PrismaService): DeliveryRepository =>
        new PrismaDeliveryRepository(prisma),
      inject: [PrismaService],
    },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
