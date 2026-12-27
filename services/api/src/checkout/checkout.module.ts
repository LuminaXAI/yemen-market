import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogModule } from '../catalog/catalog.module';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { OrdersModule } from '../orders/orders.module';
import { RegionsModule } from '../regions/regions.module';
import { CheckoutController } from './checkout.controller';
import {
  CHECKOUT_REPOSITORY,
  CheckoutRepository,
} from './checkout.repository';
import { CHECKOUT_CLOCK, CheckoutService } from './checkout.service';
import { PrismaCheckoutRepository } from './prisma-checkout.repository';
import { ReorderService } from './reorder.service';

@Module({
  imports: [CatalogModule, OrdersModule, AuthModule, DatabaseModule, RegionsModule],
  controllers: [CheckoutController],
  providers: [
    CheckoutService,
    ReorderService,
    {
      provide: CHECKOUT_REPOSITORY,
      useFactory: (prisma: PrismaService): CheckoutRepository =>
        new PrismaCheckoutRepository(prisma),
      inject: [PrismaService],
    },
    { provide: CHECKOUT_CLOCK, useValue: () => Date.now() },
  ],
  exports: [CheckoutService],
})
export class CheckoutModule {}
