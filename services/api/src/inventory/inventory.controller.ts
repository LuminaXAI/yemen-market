import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { InventoryService } from './inventory.service';

/**
 * الدفعة 21: عمليات بائع ومخزون متقدمة.
 * البائع لمتجره فقط (غيره 404)، والإدارة بصلاحيات فرعية مصنّفة في
 * حارس الدفعة 18 (inventory:read/write وproducts:write).
 */

function sendCsv(res: Response, csv: string, filename: string): void {
  res.status(200);
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="${filename}"`);
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.send(csv);
}

@Controller('seller')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerInventoryController {
  constructor(private readonly service: InventoryService) {}

  @Get('inventory/alerts')
  async alerts(@CurrentUser() user: AuthPrincipal) {
    return this.service.alerts(user.sellerId ?? '__none__');
  }

  @Get('inventory/movements')
  async movements(
    @CurrentUser() user: AuthPrincipal,
    @Query('variantId') variantId?: string,
    @Query('productId') productId?: string,
    @Query('type') type?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.movements(user.sellerId ?? '__none__', {
      variantId, productId, type, limit,
    });
  }

  @Post('inventory/variants/:id/adjust')
  @HttpCode(200)
  async adjust(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.adjustStock(user, id, body, user.sellerId ?? '__none__') };
  }

  @Patch('inventory/variants/:id/threshold')
  async threshold(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.setVariantThreshold(user, id, body, user.sellerId ?? '__none__') };
  }

  @Post('products/bulk')
  @HttpCode(200)
  async bulk(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.bulkProducts(user, body, user.sellerId ?? '__none__') };
  }

  // الدفعة 91: تعديل مخزون متغيراتي جماعياً بدلتا.
  @Post('inventory/bulk-adjust')
  @HttpCode(200)
  async bulkStockAdjust(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.bulkStockAdjust(user, body) };
  }

  // الدفعة 97: تعيين مخزون متغيراتي جماعياً بقيمة مطلقة.
  @Post('inventory/bulk-set')
  @HttpCode(200)
  async bulkStockSet(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.bulkStockSet(user, body) };
  }

  // الدفعة 102: تعيين حد تنبيه متغيراتي جماعياً.
  @Post('inventory/bulk-threshold')
  @HttpCode(200)
  async bulkThresholdSet(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.bulkThresholdSet(user, body) };
  }

  // الدفعة 90: تعديل أسعار منتجاتي جماعياً بنسبة.
  @Post('products/bulk-price-adjust')
  @HttpCode(200)
  async bulkPriceAdjust(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.bulkPriceAdjust(user, body) };
  }

  // الدفعة 96: تعيين أسعار منتجاتي جماعياً بقيمة مطلقة.
  @Post('products/bulk-price-set')
  @HttpCode(200)
  async bulkPriceSet(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.bulkPriceSet(user, body) };
  }

  @Post('products/:id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.duplicateProduct(user, id, body, user.sellerId ?? '__none__') };
  }

  @Post('products/:id/archive')
  @HttpCode(200)
  async archive(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.archiveProduct(user, id, body, user.sellerId ?? '__none__', 'archive') };
  }

  @Post('products/:id/restore')
  @HttpCode(200)
  async restore(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.archiveProduct(user, id, body, user.sellerId ?? '__none__', 'restore') };
  }

  @Post('catalog/import/preview')
  @HttpCode(200)
  async importPreview(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.importPreview(user, body) };
  }

  @Post('catalog/import')
  @HttpCode(200)
  async importApply(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.importApply(user, body) };
  }

  @Get('catalog/export')
  async exportCsv(@CurrentUser() user: AuthPrincipal, @Res() res: Response) {
    const csv = await this.service.exportCsv(user.sellerId ?? '__none__');
    sendCsv(res, csv, 'yemen-market-my-products.csv');
  }
}

@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminInventoryController {
  constructor(private readonly service: InventoryService) {}

  @Get('inventory/alerts')
  async alerts(@Query('sellerId') sellerId?: string) {
    return this.service.alerts(sellerId ?? null);
  }

  @Get('inventory/movements')
  async movements(
    @Query('sellerId') sellerId?: string,
    @Query('variantId') variantId?: string,
    @Query('productId') productId?: string,
    @Query('type') type?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.movements(sellerId ?? null, {
      variantId, productId, type, limit,
    });
  }

  @Post('inventory/variants/:id/adjust')
  @HttpCode(200)
  async adjust(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.adjustStock(user, id, body, null) };
  }

  @Patch('inventory/variants/:id/threshold')
  async threshold(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.setVariantThreshold(user, id, body, null) };
  }

  @Post('products/bulk')
  @HttpCode(200)
  async bulk(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.bulkProducts(user, body, null) };
  }

  @Post('products/:id/duplicate')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.duplicateProduct(user, id, body, null) };
  }

  @Post('products/:id/archive')
  @HttpCode(200)
  async archive(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.archiveProduct(user, id, body, null, 'archive') };
  }

  @Post('products/:id/restore')
  @HttpCode(200)
  async restore(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.archiveProduct(user, id, body, null, 'restore') };
  }

  @Get('catalog/export')
  async exportCsv(@Query('sellerId') sellerId: string | undefined, @Res() res: Response) {
    const csv = await this.service.exportCsv(sellerId ?? null);
    sendCsv(res, csv, 'yemen-market-products.csv');
  }
}
