import {
  Body, Controller, Get, Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { DeliveryFeesService } from './delivery-fees.service';

/** جدول رسوم التوصيل (الدفعة 15): إدارة فقط. */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class DeliveryFeesController {
  constructor(private readonly fees: DeliveryFeesService) {}

  @Get('admin/delivery-zones')
  async zones() {
    return { data: await this.fees.listZones() };
  }

  @Post('admin/delivery-zones')
  async createZone(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.fees.createZone(user, body) };
  }

  /** الدفعة 153: نسخ منطقة توصيل معطَّلة بلا مديريات. */
  @Post('admin/delivery-zones/:id/duplicate')
  async duplicateZone(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.fees.duplicateZone(user, id, body) };
  }

  @Patch('admin/delivery-zones/:id')
  async updateZone(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.fees.updateZone(user, id, body) };
  }

  @Get('admin/delivery-fee-rules')
  async rules(@Query() query: Record<string, string | undefined>) {
    return { data: await this.fees.listRules(query) };
  }

  @Post('admin/delivery-fee-rules')
  async createRule(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.fees.createRule(user, body) };
  }

  /** الدفعة 150: نسخ قاعدة رسم معطَّلة بنفس النطاق والرسم. */
  @Post('admin/delivery-fee-rules/:id/duplicate')
  async duplicateRule(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.fees.duplicateRule(user, id, body) };
  }

  @Patch('admin/delivery-fee-rules/:id')
  async updateRule(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.fees.updateRule(user, id, body) };
  }

  @Get('admin/delivery-fee-rules/audit')
  async audit(@Query() query: Record<string, string | undefined>) {
    return { data: await this.fees.listAudit(query) };
  }

  @Get('admin/delivery-fee-return-policy')
  async policy() {
    return { data: await this.fees.getReturnPolicy() };
  }

  @Patch('admin/delivery-fee-return-policy')
  async updatePolicy(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.fees.updateReturnPolicy(user, body) };
  }
}
