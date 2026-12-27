import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { LoyaltyService } from './loyalty.service';

/** الدفعة 39: محفظة نقاط العميل — رصيد وحركات وقواعد معلنة ومعاينة. */
@Controller('customer/loyalty')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class CustomerLoyaltyController {
  constructor(private readonly loyalty: LoyaltyService) {}

  @Get()
  async wallet(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.loyalty.customerWallet(user) };
  }

  @Get('entries')
  async entries(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const data = await this.loyalty.customerEntries(user, query);
    return { data: data.entries, meta: data };
  }

  @Post('preview')
  @HttpCode(200)
  async preview(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.loyalty.customerPreview(user, body) };
  }
}

/** الدفعة 39: إدارة قواعد الولاء والتقارير والتعديل بسبب — صلاحيات فرعية مصنّفة. */
@Controller('admin/loyalty')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminLoyaltyController {
  constructor(private readonly loyalty: LoyaltyService) {}

  @Get('rules')
  async rules() {
    return { data: await this.loyalty.adminRules() };
  }

  @Patch('rules')
  async updateRules(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.loyalty.updateRules(user, body) };
  }

  @Get('report')
  async report(@Query() query: Record<string, unknown>) {
    return { data: await this.loyalty.adminReport(query) };
  }

  @Get('accounts')
  async accounts(@Query() query: Record<string, unknown>) {
    const data = await this.loyalty.adminAccounts(query);
    return { data: data.accounts, meta: data };
  }

  @Get('accounts/:customerId')
  async account(
    @Param('customerId') customerId: string,
    @Query() query: Record<string, unknown>,
  ) {
    return { data: await this.loyalty.adminAccount(customerId, query) };
  }

  @Post('accounts/:customerId/adjust')
  @HttpCode(200)
  async adjust(
    @CurrentUser() user: AuthPrincipal,
    @Param('customerId') customerId: string,
    @Body() body: unknown,
  ) {
    return { data: await this.loyalty.adminAdjust(user, customerId, body) };
  }

  @Post('expire-due')
  @HttpCode(200)
  async expireDue(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.loyalty.adminExpireDue(user, body) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, unknown>) {
    const data = await this.loyalty.adminAudit(query);
    return { data: data.entries, meta: data };
  }
}
