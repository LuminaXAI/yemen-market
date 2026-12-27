import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { ReferralsService } from './referrals.service';

/** الدفعة 45: إحالات العميل — رمز ومشاركة وحالة مجملة بخصوصية صارمة. */
@Controller('customer/referrals')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class CustomerReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @Get()
  async mine(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.referrals.customerReferrals(user) };
  }

  @Post('code/regenerate')
  @HttpCode(200)
  async regenerate(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.referrals.regenerateCode(user, body) };
  }
}

/** الدفعة 45: إدارة الإحالات — صلاحيات فرعية مصنّفة فشل-مغلق. */
@Controller('admin/referrals')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @Get('rules')
  async rules() {
    return { data: await this.referrals.adminRules() };
  }

  @Patch('rules')
  async updateRules(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.referrals.updateRules(user, body) };
  }

  @Get('report')
  async report(@Query() query: Record<string, unknown>) {
    return { data: await this.referrals.adminReport(query) };
  }

  @Get('export')
  async export(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const file = await this.referrals.adminExport(user, query);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.content);
  }

  @Get()
  async list(@Query() query: Record<string, unknown>) {
    const data = await this.referrals.adminReferrals(query);
    return { data: data.referrals, meta: data };
  }

  @Post(':id/review')
  @HttpCode(200)
  async review(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.referrals.adminReview(user, id, body) };
  }

  @Post(':id/reverse')
  @HttpCode(200)
  async reverse(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.referrals.adminReverse(user, id, body) };
  }

  @Post('evaluate-order')
  @HttpCode(200)
  async evaluateOrder(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.referrals.adminEvaluateOrder(user, body) };
  }

  @Post('expire-due')
  @HttpCode(200)
  async expireDue(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.referrals.adminExpireDue(user, body) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, unknown>) {
    const data = await this.referrals.adminAudit(query);
    return { data: data.entries, meta: data };
  }
}
