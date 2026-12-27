import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SellerProductsService } from './seller-products.service';

/**
 * إدارة منتجات البائع: بائع فقط، ومنتجات متجره فقط (غيرها 404).
 * العميل والسائق ممنوعان (403)، وبلا دخول 401.
 */
@Controller('seller/products')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerProductsController {
  constructor(private readonly service: SellerProductsService) {}

  @Post()
  async create(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.createProduct(user, body) };
  }

  @Get()
  async list(
    @CurrentUser() user: AuthPrincipal,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('categoryId') categoryId?: string,
    @Query('archived') archived?: string,
  ) {
    return this.service.listOwnProducts(user, { q, status, lowStockOnly, categoryId, archived });
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.getOwnProduct(user, id) };
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.updateProduct(user, id, body) };
  }

  /** الدفعة 122: نشر كل مسوداتي القابلة للنشر بسبب موثق. */
  @Post('publish-all')
  @HttpCode(200)
  async publishAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.publishAllDrafts(user, body) };
  }

  /** الدفعة 125: إخفاء كل منتجاتي المنشورة بسبب موثق. */
  @Post('unpublish-all')
  @HttpCode(200)
  async unpublishAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.unpublishAll(user, body) };
  }

  /** الدفعة 129: استعادة كل منتجاتي المؤرشفة بسبب موثق. */
  @Post('restore-all')
  @HttpCode(200)
  async restoreAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.restoreAllArchived(user, body) };
  }

  /** الدفعة 130: أرشفة كل منتجاتي غير المؤرشفة بسبب موثق. */
  @Post('archive-all')
  @HttpCode(200)
  async archiveAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.service.archiveAll(user, body) };
  }

  @Post(':id/publish')
  @HttpCode(200)
  async publish(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.publish(user, id) };
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  async unpublish(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.unpublish(user, id) };
  }

  @Post(':id/suspend')
  @HttpCode(200)
  async suspend(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.suspendOwn(user, id) };
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.deleteOwn(user, id) };
  }

  @Get(':id/audit')
  async audit(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    const data = await this.service.ownAudit(user, id);
    return { data, meta: { count: data.length } };
  }
}

/** إشراف الإدارة على كل المنتجات: عرض، إيقاف مخالف بسبب، رفع إيقاف، تدقيق. */
@Controller('admin/products')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminProductsController {
  constructor(private readonly service: SellerProductsService) {}

  @Get()
  async list(
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
    @Query('categoryId') categoryId?: string,
    @Query('sellerId') sellerId?: string,
    @Query('archived') archived?: string,
  ) {
    return this.service.listAllProducts({ q, status, lowStockOnly, categoryId, sellerId, archived });
  }

  @Get('audit')
  async audit(@Query('productId') productId?: string) {
    const data = await this.service.allAudit(productId);
    return { data, meta: { count: data.length } };
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return { data: await this.service.getAnyProduct(id) };
  }

  @Post(':id/suspend')
  @HttpCode(200)
  async suspend(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.adminSuspend(user, id, body) };
  }

  @Post(':id/unsuspend')
  @HttpCode(200)
  async unsuspend(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.adminUnsuspend(user, id) };
  }
}
