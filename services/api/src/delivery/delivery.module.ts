import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrdersModule } from '../orders/orders.module';
import { RegionsModule } from '../regions/regions.module';
import {
  DELIVERY_PROVIDER,
  ManualDeliveryProvider,
  MockExternalDeliveryProvider,
} from './delivery.adapter';
import { DeliveryController } from './delivery.controller';
import {
  DELIVERY_REPOSITORY,
  DeliveryRepository,
} from './delivery.repository';
import { DeliveryService } from './delivery.service';
import { PrismaDeliveryRepository } from './prisma-delivery.repository';

@Module({
  imports: [AuthModule, OrdersModule, DatabaseModule, RegionsModule, NotificationsModule],
  controllers: [DeliveryController],
  providers: [
    DeliveryService,
    ManualDeliveryProvider,
    MockExternalDeliveryProvider,
    {
      provide: DELIVERY_REPOSITORY,
      useFactory: (prisma: PrismaService): DeliveryRepository =>
        new PrismaDeliveryRepository(prisma),
      inject: [PrismaService],
    },
    // المزوّد الافتراضي يدوي داخلي؛ Mock الخارجي موسوم ولا يُفعَّل إلا بقرار موثق.
    { provide: DELIVERY_PROVIDER, useExisting: ManualDeliveryProvider },
  ],
  exports: [DeliveryService, DELIVERY_REPOSITORY],
})
export class DeliveryModule {}
