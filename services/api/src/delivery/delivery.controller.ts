import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { DeliveryService } from './delivery.service';

/**
 * إدارة الطلبات والتوصيل اليدوي وتحصيل COD والدفتر المالي (الدفعة 5 + DB-6).
 * كل نقطة محمية بالهوية والدور، والعزل داخل الخدمة (غير صاحب الشحنة 404).
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class DeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  @Get('admin/orders')
  @Roles('admin')
  listAdminOrders(@Query() query: Record<string, string | undefined>) {
    return this.delivery.listAdminOrders(query);
  }

  @Get('seller/orders')
  @Roles('seller')
  listSellerOrders(@CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>) {
    return this.delivery.listSellerOrders(user, query);
  }

  @Get('admin/drivers')
  @Roles('admin')
  async listDrivers() {
    const data = await this.delivery.listDrivers();
    return { data, meta: { count: data.length } };
  }

  @Post('admin/orders/:id/assign-driver')
  @HttpCode(201)
  @Roles('admin')
  async assignDriver(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.assignDriver(user, id, body) };
  }

  @Post('admin/shipments/:id/confirm-delivery')
  @HttpCode(200)
  @Roles('admin')
  async confirmDelivery(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.adminConfirmDelivery(user, id, body) };
  }

  @Post('admin/shipments/:id/regenerate-otp')
  @HttpCode(200)
  @Roles('admin')
  async regenerateOtp(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.delivery.regenerateOtp(user, id) };
  }

  @Post('admin/shipments/:id/settle')
  @HttpCode(200)
  @Roles('admin')
  async settle(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.settleCod(user, id, body) };
  }

  @Post('admin/shipments/:id/cod-collection')
  @HttpCode(201)
  @Roles('admin')
  async adminCollect(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.recordCollection(user, id, body) };
  }

  @Get('admin/reports/cod')
  @Roles('admin')
  async codReport(@Query() query: Record<string, string | undefined>) {
    return { data: await this.delivery.codReport(query) };
  }

  @Get('admin/reports/financial')
  @Roles('admin')
  async financialReport(@Query() query: Record<string, string | undefined>) {
    return { data: await this.delivery.financialReport(query) };
  }

  /** ملخص نقد السائق لنفسه: عرض فقط، التسوية إجراء إدارة. */
  @Get('driver/cod-summary')
  @Roles('driver')
  async driverCodSummary(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.delivery.driverCodSummary(user) };
  }

  @Get('driver/shipments')
  @Roles('driver')
  listDriverShipments(@CurrentUser() user: AuthPrincipal, @Query() query: Record<string, string | undefined>) {
    return this.delivery.listDriverShipments(user, query);
  }

  @Get('driver/shipments/:id')
  @Roles('driver')
  async getDriverShipment(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.delivery.getDriverShipment(user, id) };
  }

  @Post('driver/shipments/:id/accept')
  @HttpCode(200)
  @Roles('driver')
  async accept(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.delivery.acceptAssignment(user, id) };
  }

  @Post('driver/shipments/:id/reject')
  @HttpCode(200)
  @Roles('driver')
  async reject(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.rejectAssignment(user, id, body) };
  }

  @Post('driver/shipments/:id/transition')
  @HttpCode(200)
  @Roles('driver')
  async transition(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.transitionShipment(user, id, body) };
  }

  @Post('driver/shipments/:id/cod-collection')
  @HttpCode(201)
  @Roles('driver')
  async collect(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.recordCollection(user, id, body) };
  }

  @Post('driver/shipments/:id/parcel-receipt')
  @HttpCode(200)
  @Roles('driver')
  async parcelReceipt(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.confirmParcelReceipt(user, id, body) };
  }

  @Post('driver/shipments/:id/issue-report')
  @HttpCode(201)
  @Roles('driver')
  async issueReport(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.reportShipmentIssue(user, id, body) };
  }

  @Post('driver/shipments/:id/contact-attempt')
  @HttpCode(201)
  @Roles('driver')
  async contactAttempt(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.recordContactAttempt(user, id, body) };
  }

  @Post('driver/shipments/:id/arrival-eta')
  @HttpCode(200)
  @Roles('driver')
  async arrivalEta(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.announceArrivalEta(user, id, body) };
  }

  @Post('driver/shipments/:id/deliver')
  @HttpCode(200)
  @Roles('driver')
  async deliver(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.deliverWithOtp(user, id, body) };
  }

  @Post('customer/orders/:id/driver-rating')
  @HttpCode(200)
  @Roles('customer')
  async driverRating(@CurrentUser() user: AuthPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.delivery.rateDriver(user, id, body) };
  }

  @Get('orders/:id/tracking')
  @Roles('customer')
  async tracking(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.delivery.customerTracking(user, id) };
  }
}
