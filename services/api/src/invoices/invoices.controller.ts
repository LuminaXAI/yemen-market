import {
  Body, Controller, Get, Headers, HttpCode, Param, Post, Query,
  Res, UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { InvoicesService } from './invoices.service';

/**
 * الدفعة 44: طلبات فرعية وفواتير بعزل خادمي — العميل فرعياته
 * وفواتيره، البائع فرعيه وحده (غيره 403)، الإدارة الكل بصلاحية
 * مالية مصنفة. الإبطال والإشعار الدائن للإدارة فقط.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class InvoicesController {
  constructor(private readonly service: InvoicesService) {}

  @Get('orders/:id/suborders')
  @Roles('customer', 'seller', 'admin')
  async orderSuborders(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    const data = await this.service.listSuborders(user, { orderId: id });
    return { data, meta: { count: data.length } };
  }

  @Get('suborders')
  @Roles('customer', 'seller', 'admin')
  async listSuborders(
    @CurrentUser() user: AuthPrincipal,
    @Query('sellerId') sellerId?: string,
    @Query('isDemo') isDemo?: string,
  ) {
    const data = await this.service.listSuborders(
      user, { sellerId, isDemo },
    );
    return { data, meta: { count: data.length } };
  }

  @Get('suborders/:id')
  @Roles('customer', 'seller', 'admin')
  async getSuborder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.service.getSuborder(user, id) };
  }


  @Post('seller/suborders/:id/pack')
  @HttpCode(200)
  @Roles('seller')
  async packSuborder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.packSuborder(user, id, body) };
  }

  @Post('seller/suborders/:id/shortage-report')
  @HttpCode(201)
  @Roles('seller')
  async reportShortage(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.reportSuborderShortage(user, id, body),
    };
  }

  @Post('seller/suborders/:id/ready-for-pickup')
  @HttpCode(200)
  @Roles('seller')
  async markReadyForPickup(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.markReadyForPickup(user, id, body),
    };
  }

  @Post('seller/suborders/:id/handling-instructions')
  @HttpCode(200)
  @Roles('seller')
  async setHandlingInstructions(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.setHandlingInstructions(user, id, body),
    };
  }

  @Post('seller/suborders/:id/preparation-delay')
  @HttpCode(200)
  @Roles('seller')
  async reportPreparationDelay(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.reportPreparationDelay(user, id, body),
    };
  }

  @Post('seller/suborders/:id/parcel-dimensions')
  @HttpCode(200)
  @Roles('seller')
  async setParcelDimensions(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.setParcelDimensions(user, id, body),
    };
  }

  @Post('seller/suborders/:id/parcel-seal')
  @HttpCode(200)
  @Roles('seller')
  async setParcelSeal(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.setParcelSeal(user, id, body),
    };
  }

  @Post('seller/suborders/:id/handover')
  @HttpCode(200)
  @Roles('seller')
  async handoverSuborder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.service.handoverSuborder(user, id, body),
    };
  }

  @Post('suborders/:id/invoice')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin')
  async issueInvoice(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return {
      data: await this.service.issueInvoice(user, id, idempotencyKey),
    };
  }

  @Get('invoices')
  @Roles('customer', 'seller', 'admin')
  async listInvoices(
    @CurrentUser() user: AuthPrincipal,
    @Query('status') status?: string,
    @Query('isDemo') isDemo?: string,
    @Query('sellerId') sellerId?: string,
  ) {
    const data = await this.service.listInvoices(
      user, { status, isDemo, sellerId },
    );
    return { data, meta: { count: data.length } };
  }

  @Get('invoices/:id')
  @Roles('customer', 'seller', 'admin')
  async getInvoice(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.service.getInvoice(user, id) };
  }

  @Get('invoices/:id/export')
  @Roles('customer', 'seller', 'admin')
  async exportInvoice(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Query('format') format: string | undefined,
    @Res() res: Response,
  ) {
    const result = await this.service.exportInvoice(user, id, format);
    res.setHeader('content-type', result.contentType);
    res.setHeader(
      'content-disposition',
      `attachment; filename="${result.filename}"`,
    );
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(result.content);
  }

  @Post('admin/invoices/:id/void')
  @HttpCode(200)
  @Roles('admin')
  async voidInvoice(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.voidInvoice(user, id, body) };
  }

  @Post('admin/invoices/:id/credit-notes')
  @HttpCode(200)
  @Roles('admin')
  async createCreditNote(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return {
      data: await this.service.createCreditNote(
        user, id, body, idempotencyKey,
      ),
    };
  }
}
