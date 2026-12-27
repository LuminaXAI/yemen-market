import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { ImageSigningService } from '../product-images/image-signing';
import { ProductImagesModule } from '../product-images/product-images.module';
import { CatalogController } from './catalog.controller';
import { CATALOG_REPOSITORY, CatalogRepository } from './catalog.repository';
import { CatalogService } from './catalog.service';
import { PrismaCatalogRepository } from './prisma-catalog.repository';

@Module({
  imports: [DatabaseModule, ProductImagesModule],
  controllers: [CatalogController],
  providers: [
    CatalogService,
    {
      provide: CATALOG_REPOSITORY,
      useFactory: (prisma: PrismaService, signing: ImageSigningService): CatalogRepository =>
        new PrismaCatalogRepository(prisma, signing),
      inject: [PrismaService, ImageSigningService],
    },
  ],
  exports: [CatalogService, CATALOG_REPOSITORY],
})
export class CatalogModule {}
