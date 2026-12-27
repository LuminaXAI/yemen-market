import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { RiskService } from './risk.service';

/**
 * الدفعة 35: لوحة مخاطر إدارة فقط، مصنّفة في حارس الصلاحيات
 * الفرعية (risk:read/write/decide). لا مسار هنا يحظر أو يجمّد أو
 * يلغي — القرارات سجلات مراجعة بشرية موثقة فقط.
 */
@Controller('admin/risk')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class RiskController {
  constructor(private readonly risk: RiskService) {}

  @Get('rules')
  rules() {
    return { data: this.risk.rules() };
  }

  @Get('summary')
  async summary(@Query() query: Record<string, string | undefined>) {
    return { data: await this.risk.summary(query) };
  }

  @Get('cases')
  async list(@Query() query: Record<string, string | undefined>) {
    return this.risk.list(query);
  }

  @Get('cases/:id')
  async get(@Param('id') id: string) {
    return { data: await this.risk.get(id) };
  }

  @Get('cases/:id/audit')
  async audit(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.risk.auditTrail(id, query);
  }

  @Post('evaluate')
  async evaluate(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.risk.evaluate(user, body) };
  }

  @Post('cases/:id/review')
  async review(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.risk.startReview(user, id, body) };
  }

  @Post('cases/:id/decide')
  async decide(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.risk.decide(user, id, body) };
  }

  @Post('cases/:id/appeal')
  async appeal(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.risk.appeal(user, id, body) };
  }

  @Post('cases/:id/reopen')
  async reopen(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.risk.reopen(user, id, body) };
  }
}
