import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { PromotionsService } from './promotions.service';

/**
 * الدفعة 19 — عروض وكوبونات: إدارة (صلاحيات فرعية في الحارس
 * العالمي) وبائع لعروضه فقط وعميل للمتاح له. الفرض خادمي دائماً.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Get('coupons/available')
  @Roles('customer')
  async available(@CurrentUser() user: AuthPrincipal) {
    const data = await this.promotions.availableForCustomer(user);
    return { data, meta: { count: data.length } };
  }

  @Get('admin/coupons')
  @Roles('admin')
  async listAdmin(@Query() query: Record<string, string | undefined>) {
    const data = await this.promotions.listAdmin(query);
    return { data, meta: { count: data.length } };
  }

  @Post('admin/coupons')
  @Roles('admin')
  async createAdmin(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.promotions.createAdmin(user, body) };
  }

  /** الدفعة 123: تعطيل كل كوبونات المنصة النشطة دفعة واحدة بسبب موثق. */
  @Post('admin/coupons/deactivate-all')
  @HttpCode(200)
  @Roles('admin')
  async deactivateAllAdmin(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return {
      data: await this.promotions.deactivateAllAdmin(user, body),
    };
  }

  /** الدفعة 126: تفعيل كل كوبونات المنصة المعطَّلة دفعة واحدة بسبب موثق. */
  @Post('admin/coupons/activate-all')
  @HttpCode(200)
  @Roles('admin')
  async activateAllAdmin(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return {
      data: await this.promotions.activateAllAdmin(user, body),
    };
  }

  @Get('admin/coupons/:code')
  @Roles('admin')
  async getAdmin(@Param('code') code: string) {
    return { data: await this.promotions.getAdmin(code) };
  }

  @Patch('admin/coupons/:code')
  @Roles('admin')
  async updateAdmin(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.promotions.updateAdmin(user, code, body) };
  }

  @Post('admin/coupons/:code/deactivate')
  @HttpCode(200)
  @Roles('admin')
  async deactivateAdmin(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.promotions.deactivateAdmin(user, code, body) };
  }

  @Post('admin/coupons/:code/activate')
  @HttpCode(200)
  @Roles('admin')
  async activateAdmin(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.promotions.activateAdmin(user, code, body) };
  }

  /** الدفعة 142: نسخ كوبون المنصة برمز جديد معطَّلاً. */
  @Post('admin/coupons/:code/duplicate')
  @HttpCode(201)
  @Roles('admin')
  async duplicateAdmin(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.promotions.duplicateAdmin(user, code, body),
    };
  }

  @Get('seller/coupons')
  @Roles('seller')
  async listSeller(@CurrentUser() user: AuthPrincipal) {
    const data = await this.promotions.listSeller(user);
    return { data, meta: { count: data.length } };
  }

  @Post('seller/coupons')
  @Roles('seller')
  async createSeller(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.promotions.createSeller(user, body) };
  }

  /** الدفعة 116: تعطيل كل كوبوناتي النشطة دفعة واحدة بسبب موثق. */
  @Post('seller/coupons/deactivate-all')
  @HttpCode(200)
  @Roles('seller')
  async deactivateAllSeller(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.promotions.deactivateAllSeller(user, body),
    };
  }

  /** الدفعة 118: تفعيل كل كوبوناتي المعطَّلة دفعة واحدة بسبب موثق. */
  @Post('seller/coupons/activate-all')
  @HttpCode(200)
  @Roles('seller')
  async activateAllSeller(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.promotions.activateAllSeller(user, body),
    };
  }

  @Get('seller/coupons/:code')
  @Roles('seller')
  async getSeller(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
  ) {
    return { data: await this.promotions.getSeller(user, code) };
  }

  @Patch('seller/coupons/:code')
  @Roles('seller')
  async updateSeller(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.promotions.updateSeller(user, code, body) };
  }

  /** الدفعة 141: نسخ كوبوني برمز جديد معطَّلاً. */
  @Post('seller/coupons/:code/duplicate')
  @HttpCode(201)
  @Roles('seller')
  async duplicateSeller(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.promotions.duplicateSeller(user, code, body),
    };
  }

  @Post('seller/coupons/:code/deactivate')
  @HttpCode(200)
  @Roles('seller')
  async deactivateSeller(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.promotions.deactivateSeller(user, code, body) };
  }

  @Post('seller/coupons/:code/activate')
  @HttpCode(200)
  @Roles('seller')
  async activateSeller(
    @CurrentUser() user: AuthPrincipal,
    @Param('code') code: string,
    @Body() body: unknown,
  ) {
    return { data: await this.promotions.activateSeller(user, code, body) };
  }
}
