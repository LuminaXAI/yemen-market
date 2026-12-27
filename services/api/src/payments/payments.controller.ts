import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch,
  Post, Put, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { MAX_IMAGE_BYTES } from '../product-images/image-processing';
import { PaymentsService } from './payments.service';

/** قراءة جسم ثنائي بحد صارم؛ انقطاع الاتصال لا يترك إيصالاً مقدَّماً. */
async function readRawBody(req: Request): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buf.length;
      if (total > MAX_IMAGE_BYTES) {
        throw bilingualError(
          HttpStatus.PAYLOAD_TOO_LARGE,
          'RECEIPT_TOO_LARGE',
          `حجم الإيصال يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
          `Receipt exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
        );
      }
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof Error && 'getStatus' in error) throw error;
    throw bilingualError(
      HttpStatus.BAD_REQUEST,
      'UPLOAD_INTERRUPTED',
      'انقطع رفع الإيصال، حاول مجدداً برابط رفع جديد',
      'Receipt upload was interrupted; retry with a new upload link',
    );
  }
  return Buffer.concat(chunks);
}

/**
 * دفع التحويل اليدوي (الدفعة 11): حسابات للإدارة تضيفها صراحة،
 * إيصال خاص للعميل صاحب الطلب، مراجعة واعتماد/رفض/ردّ للإدارة
 * وحدها، وحالة دفع فقط للبائع. لا اعتماد لعميل أو بائع عبر API.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('payment-methods/manual-transfer/accounts')
  @Roles('customer', 'admin')
  async accounts() {
    const data = await this.payments.listActiveAccounts();
    return { data, meta: { count: data.length } };
  }

  @Get('orders/:id/payment')
  @Roles('customer', 'seller', 'admin')
  async paymentForOrder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ) {
    return { data: await this.payments.getPaymentForOrder(user, id) };
  }

  @Post('orders/:id/payment/account')
  @HttpCode(200)
  @Roles('customer')
  async changeAccount(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.payments.changeAccount(user, id, body) };
  }

  @Post('orders/:id/payment/receipt/upload-intent')
  @Roles('customer')
  async receiptIntent(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.payments.createReceiptIntent(user, id, body) };
  }

  @Get('admin/manual-transfer/accounts')
  @Roles('admin')
  async adminAccounts() {
    const data = await this.payments.listAdminAccounts();
    return { data, meta: { count: data.length } };
  }

  @Post('admin/manual-transfer/accounts')
  @Roles('admin')
  async createAccount(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.payments.createAccount(user, body) };
  }

  @Patch('admin/manual-transfer/accounts/:id')
  @Roles('admin')
  async updateAccount(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.payments.updateAccount(user, id, body) };
  }

  @Get('admin/payments')
  @Roles('admin')
  async adminPayments(@Query('status') status?: string) {
    const data = await this.payments.listAdminPayments({ status });
    return { data, meta: { count: data.length } };
  }

  @Post('admin/payments/expire-due')
  @HttpCode(200)
  @Roles('admin')
  async expireDue(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.payments.expireDuePayments(user) };
  }

  @Post('admin/payment-receipts/cleanup')
  @HttpCode(200)
  @Roles('admin')
  async cleanup(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.payments.cleanupReceipts(user) };
  }

  @Get('admin/reports/manual-transfer')
  @Roles('admin')
  async report() {
    return { data: await this.payments.manualTransferReport() };
  }

  @Get('admin/payments/:id')
  @Roles('admin')
  async adminPayment(@Param('id') id: string) {
    return { data: await this.payments.getAdminPayment(id) };
  }

  @Post('admin/payments/:id/start-review')
  @HttpCode(200)
  @Roles('admin')
  async startReview(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.payments.startReview(user, id, body, key) };
  }

  @Post('admin/payments/:id/approve')
  @HttpCode(200)
  @Roles('admin')
  async approve(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.payments.approve(user, id, body, key) };
  }

  @Post('admin/payments/:id/reject')
  @HttpCode(200)
  @Roles('admin')
  async reject(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.payments.reject(user, id, body, key) };
  }

  @Post('admin/payments/:id/refund-pending')
  @HttpCode(200)
  @Roles('admin')
  async refundPending(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.payments.refundPending(user, id, body, key) };
  }

  @Post('admin/payments/:id/refund-paid')
  @HttpCode(200)
  @Roles('admin')
  async refundPaid(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.payments.refundPaid(user, id, body, key) };
  }
}

/** الرفع برابط موقّع قصير مربوط بالإيصال والدفع والطلب والعميل. */
@Controller('payment-receipts/upload')
export class SignedReceiptUploadController {
  constructor(private readonly payments: PaymentsService) {}

  @Put(':token')
  async upload(@Param('token') token: string, @Req() req: Request) {
    const buffer = await readRawBody(req);
    const data = await this.payments.completeReceiptUpload(
      token, buffer, req.headers['content-type'],
    );
    return { data };
  }
}

/** عرض إيصال خاص برابط موقّع قصير فقط؛ لا مسار عام ولا مفتاح تخزين. */
@Controller('payment-receipts')
export class ReceiptContentController {
  constructor(private readonly payments: PaymentsService) {}

  @Get(':id/content')
  async content(
    @Param('id') id: string,
    @Query('token') token: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, mimeType, filename } =
      await this.payments.getReceiptContent(id, token ?? '');
    res
      .status(200)
      .set({
        'content-type': mimeType,
        'content-length': String(buffer.length),
        'content-disposition': `inline; filename="${filename}"`,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-store',
      })
      .send(buffer);
  }
}
