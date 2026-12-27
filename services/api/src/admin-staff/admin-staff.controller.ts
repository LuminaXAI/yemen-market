import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { AdminStaffService } from './admin-staff.service';

/**
 * الدفعة 18: موظفو الإدارة والتدقيق الموحد — مالك فقط خادمياً
 * (صلاحيات staff:manage وaudit:* في حارس الصلاحيات العالمي).
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminStaffController {
  constructor(private readonly staff: AdminStaffService) {}

  @Get('admin/staff')
  async list(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.staff.listStaff(user) };
  }

  @Post('admin/staff/invite')
  @HttpCode(200)
  async invite(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.staff.invite(user, body) };
  }

  @Post('admin/staff/invitations/:id/revoke')
  @HttpCode(200)
  async revokeInvitation(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.staff.revokeInvitation(user, id, body) };
  }

  @Patch('admin/staff/:id/role')
  async changeRole(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.staff.changeRole(user, id, body) };
  }

  @Post('admin/staff/:id/suspend')
  @HttpCode(200)
  async suspend(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.staff.suspend(user, id, body) };
  }

  @Post('admin/staff/:id/reactivate')
  @HttpCode(200)
  async reactivate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.staff.reactivate(user, id, body) };
  }

  @Post('admin/staff/:id/revoke')
  @HttpCode(200)
  async revoke(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.staff.revoke(user, id, body) };
  }

  @Get('admin/audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return this.staff.searchAudit(query);
  }

  @Get('admin/audit/export')
  async exportAudit(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.staff.exportAudit(user, query);
    res
      .status(200)
      .set({
        'content-type': file.contentType,
        'content-disposition': `attachment; filename="${file.filename}"`,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      })
      .send(file.content);
  }
}
