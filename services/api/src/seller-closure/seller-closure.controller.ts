import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SellerClosureService } from './seller-closure.service';

/**
 * الدفعة 55 — إغلاق متجر البائع المؤقت: البائع يدير إغلاق
 * متجره وحده (لا معرّف متجر في طلب البائع أصلاً)، والإدارة
 * تقرأ حالة متجر بصلاحية sellers:read المصنفة خادمياً.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class SellerClosureController {
  constructor(private readonly service: SellerClosureService) {}

  @Get('seller/store-closure')
  @Roles('seller')
  async getMine(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.getMine(user) };
  }

  @Post('seller/store-closure')
  @Roles('seller')
  async create(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.service.create(user, body) };
  }

  /** الدفعة 146: نسخ إغلاق منتهٍ/ملغي مجدولاً مستقبلياً. */
  @Post('seller/store-closure/:id/duplicate')
  @Roles('seller')
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.duplicate(user, id, body) };
  }

  @Patch('seller/store-closure/:id')
  @Roles('seller')
  async editScheduled(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.editScheduled(user, id, body) };
  }

  @Patch('seller/store-closure/:id/active-end')
  @Roles('seller')
  async adjustActiveEnd(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.adjustActiveEnd(user, id, body) };
  }

  @Post('seller/store-closure/:id/cancel')
  @HttpCode(200)
  @Roles('seller')
  async cancel(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.cancel(user, id, body) };
  }

  @Post('seller/store-closure/:id/end')
  @HttpCode(200)
  @Roles('seller')
  async end(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.end(user, id, body) };
  }

  @Get('admin/store-closures')
  @Roles('admin')
  async adminList(
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.service.adminList(query) };
  }

  @Post('admin/sellers/:id/store-closure/:closureId/cancel')
  @HttpCode(200)
  @Roles('admin')
  async adminCancel(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Param('closureId') closureId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.adminCancel(user, id, closureId, body),
    };
  }

  @Get('admin/sellers/:id/store-closure')
  @Roles('admin')
  async getForAdmin(@Param('id') id: string) {
    return { data: await this.service.getForAdmin(id) };
  }
}
