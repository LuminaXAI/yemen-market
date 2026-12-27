import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { SellerAnnouncementsService } from './seller-announcements.service';

/** إعلانات متجر البائع وحده (الدفعة 71): غير البائع 403 وبلا دخول 401. */
@Controller('seller/announcements')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class SellerAnnouncementsController {
  constructor(
    private readonly announcements: SellerAnnouncementsService,
  ) {}

  @Get()
  async mine(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.announcements.mine(user) };
  }

  @Post()
  @HttpCode(201)
  async publish(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.announcements.publish(user, body) };
  }

  /** الدفعة 137: إيقاف كل إعلانات البائع (نشط ومجدول). */
  @Post('stop-all')
  @HttpCode(200)
  async stopAll(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.announcements.stopAll(user, body),
    };
  }

  /** الدفعة 143: نسخ إعلان منتهٍ/ملغي مجدولاً مستقبلياً. */
  @Post(':id/duplicate')
  @HttpCode(201)
  async duplicate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.announcements.duplicate(user, id, body),
    };
  }

  /** الدفعة 78: تعديل مجدول قبل بدئه (البائع وحده). */
  @Patch(':id')
  async editScheduled(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.announcements.editScheduled(user, id, body),
    };
  }

  /** الدفعة 78: إلغاء مجدول قبل بدئه يحرر مكان الإعلان. */
  @Post(':id/cancel')
  @HttpCode(200)
  async cancelScheduled(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.announcements.cancelScheduled(user, id, body),
    };
  }

  /** الدفعة 85: تمديد/تقصير نهاية إعلان نشط (البائع وحده). */
  @Patch(':id/active-end')
  async adjustActiveEnd(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.announcements.adjustActiveEnd(user, id, body),
    };
  }

  @Post(':id/end')
  @HttpCode(200)
  async end(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.announcements.end(user, id, body) };
  }
}

/** إعلان متجر نشط للعامة بلا جلسة وبلا عدّادات أو هويات. */
@Controller('catalog/sellers')
export class PublicSellerAnnouncementController {
  constructor(
    private readonly announcements: SellerAnnouncementsService,
  ) {}

  @Get(':id/announcement')
  async announcement(@Param('id') id: string) {
    return { data: await this.announcements.publicForSeller(id) };
  }
}

/** إشراف إعلانات المتاجر بصلاحيات sellers:read/write المصنفة. */
@Controller('admin/seller-announcements')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminSellerAnnouncementsController {
  constructor(
    private readonly announcements: SellerAnnouncementsService,
  ) {}

  @Get()
  async list(@Query() query: Record<string, string | undefined>) {
    return { data: await this.announcements.adminList(query) };
  }

  @Post(':id/hide')
  @HttpCode(200)
  async hide(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.announcements.adminHide(user, id, body) };
  }
}
