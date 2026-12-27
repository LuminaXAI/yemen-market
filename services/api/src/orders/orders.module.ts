import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { RegionsModule } from '../regions/regions.module';
import { OrdersController } from './orders.controller';
import { ORDERS_REPOSITORY, OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';
import { PrismaOrdersRepository } from './prisma-orders.repository';

@Module({
  imports: [CatalogModule, AuthModule, DatabaseModule, RegionsModule],
  controllers: [OrdersController],
  providers: [
    OrdersService,
    {
      provide: ORDERS_REPOSITORY,
      useFactory: (prisma: PrismaService): OrdersRepository =>
        new PrismaOrdersRepository(prisma),
      inject: [PrismaService],
    },
  ],
  exports: [OrdersService, ORDERS_REPOSITORY],
})
export class OrdersModule {}
