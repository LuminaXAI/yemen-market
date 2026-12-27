import {
  Body, Controller, Get, HttpCode, Param, Post, Query, Res, UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { AccountSecurityService } from './account-security.service';

/** الدفعة 23: «جلستي وأماني» لكل دور مسجل، بفرض خادمي وعزل حساب. */
@Controller('account')
@UseGuards(AuthGuard)
export class AccountSecurityController {
  constructor(private readonly service: AccountSecurityService) {}

  @Get('security-overview')
  async overview(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.overview(user) };
  }

  @Post('phone-change/request')
  @HttpCode(200)
  async requestPhoneChange(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.service.requestPhoneChange(user, body) };
  }

  @Post('phone-change/verify')
  @HttpCode(200)
  async verifyPhoneChange(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.service.verifyPhoneChange(user, body) };
  }

  @Post('phone-change/:requestId/cancel')
  @HttpCode(200)
  async cancelPhoneChange(
    @CurrentUser() user: AuthPrincipal,
    @Param('requestId') requestId: string,
  ) {
    return { data: await this.service.cancelPhoneChange(user, requestId) };
  }

  @Post('deactivate')
  @HttpCode(200)
  async deactivate(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.deactivate(user, body) };
  }

  @Post('deletion/request')
  @HttpCode(200)
  async requestDeletion(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.service.requestDeletion(user, body) };
  }

  @Post('deletion/cancel')
  @HttpCode(200)
  async cancelDeletion(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.cancelDeletion(user) };
  }

  @Post('data-export')
  @HttpCode(201)
  async createExport(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.createExport(user, body) };
  }

  @Get('data-export')
  async listExports(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.listExports(user) };
  }

  @Post('data-export/:id/download-link')
  @HttpCode(200)
  async downloadLink(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.service.exportDownloadLink(user, id) };
  }

  /** تنزيل عبر BFF مصادق + رابط موقّع قصير؛ لا تخزين مؤقت أبداً. */
  @Get('data-export/:id/download')
  async download(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Query('token') token: string,
    @Res() res: Response,
  ) {
    const file = await this.service.downloadExport(user, id, token ?? '');
    res.setHeader(
      'content-type',
      file.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
    );
    res.setHeader(
      'content-disposition',
      `attachment; filename="yemen-market-my-data.${file.format}"`,
    );
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-export-sha256', file.sha256);
    res.send(file.content);
  }
}

/** إدارة أمن: صلاحية security:* صريحة (مالك افتراضياً) وسبب وتدقيق. */
@Controller('admin/account-security')
@Roles('admin')
@UseGuards(AuthGuard, RolesGuard)
export class AdminAccountSecurityController {
  constructor(private readonly service: AccountSecurityService) {}

  @Get('users/:id/sessions')
  async userSessions(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Query('reason') reason: string,
  ) {
    return { data: await this.service.adminUserSessions(user, id, reason) };
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(200)
  async revokeUserSessions(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.adminRevokeUserSessions(user, id, body) };
  }

  @Get('events')
  async events(@Query() query: Record<string, unknown>) {
    return { data: await this.service.adminSecurityEvents(query) };
  }

  @Post('deletions/run-due')
  @HttpCode(200)
  async runDueDeletions(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.executeDueDeletions(user) };
  }

  @Post('exports/cleanup')
  @HttpCode(200)
  async cleanupExports(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.service.adminCleanupExports(user) };
  }
}
