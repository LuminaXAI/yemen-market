import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch,
  Post, Put, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { MAX_IMAGE_BYTES } from '../product-images/image-processing';
import { WalletService } from './wallet.service';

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

/** الدفعة 46: محفظة العميل النقدية — رصيد مفصول وقيود وطلب شحن بإيصال. */
@Controller('customer/wallet')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class CustomerWalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  async walletView(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.wallet.customerWallet(user) };
  }

  @Get('entries')
  async entries(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const data = await this.wallet.customerEntries(user, query);
    return { data: data.entries, meta: data };
  }

  @Post('topups')
  async createTopup(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.wallet.createTopup(user, body, key) };
  }

  @Get('topups')
  async topups(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const data = await this.wallet.customerTopups(user, query);
    return { data: data.topups, meta: data };
  }

  @Get('topups/:id')
  async topup(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.wallet.customerTopup(user, id) };
  }

  @Post('topups/:id/receipt/upload-intent')
  async receiptIntent(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.wallet.createReceiptIntent(user, id, body) };
  }
}

/** رفع إيصال شحن برابط موقّع قصير مربوط بالإيصال والطلب والعميل. */
@Controller('wallet-topup-receipts/upload')
export class WalletReceiptUploadController {
  constructor(private readonly wallet: WalletService) {}

  @Put(':token')
  async upload(@Param('token') token: string, @Req() req: Request) {
    const buffer = await readRawBody(req);
    const data = await this.wallet.completeReceiptUpload(
      token, buffer, req.headers['content-type'],
    );
    return { data };
  }
}

/** عرض إيصال شحن خاص برابط موقّع قصير فقط. */
@Controller('wallet-topup-receipts')
export class WalletReceiptContentController {
  constructor(private readonly wallet: WalletService) {}

  @Get(':id/content')
  async content(
    @Param('id') id: string,
    @Query('token') token: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, mimeType } =
      await this.wallet.getReceiptContent(id, token ?? '');
    res
      .status(200)
      .set({
        'content-type': mimeType,
        'content-length': String(buffer.length),
        'content-disposition': 'inline; filename="wallet-receipt"',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-store',
      })
      .send(buffer);
  }
}

/** الدفعة 46: إدارة المحفظة النقدية — صلاحية مالية مصنّفة فشل-مغلق. */
@Controller('admin/wallet')
@UseGuards(AuthGuard, RolesGuard)
@Roles('admin')
export class AdminWalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get('rules')
  async rules() {
    return { data: await this.wallet.adminRules() };
  }

  @Patch('rules')
  async updateRules(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.wallet.updateRules(user, body) };
  }

  @Get('report')
  async report(@Query() query: Record<string, unknown>) {
    return { data: await this.wallet.adminReport(query) };
  }

  @Get('accounts')
  async accounts(@Query() query: Record<string, unknown>) {
    const data = await this.wallet.adminAccounts(query);
    return { data: data.accounts, meta: data };
  }

  @Get('accounts/:customerId')
  async account(@Param('customerId') customerId: string) {
    return { data: await this.wallet.adminAccount(customerId) };
  }

  @Get('entries')
  async entries(@Query() query: Record<string, unknown>) {
    const data = await this.wallet.adminEntries(query);
    return { data: data.entries, meta: data };
  }

  @Get('topups')
  async topups(@Query() query: Record<string, unknown>) {
    const data = await this.wallet.adminTopups(query);
    return { data: data.topups, meta: data };
  }

  @Get('topups/:id')
  async topup(@Param('id') id: string) {
    return { data: await this.wallet.adminTopup(id) };
  }

  @Post('topups/:id/start-review')
  @HttpCode(200)
  async startReview(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.wallet.startReview(user, id, body, key) };
  }

  @Post('topups/:id/approve')
  @HttpCode(200)
  async approve(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.wallet.approveTopup(user, id, body, key) };
  }

  @Post('topups/:id/reject')
  @HttpCode(200)
  async reject(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.wallet.rejectTopup(user, id, body, key) };
  }

  @Post('topups/expire-due')
  @HttpCode(200)
  async expireDue(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.wallet.expireDueTopups(user, body) };
  }

  @Get('export')
  async export(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.wallet.adminExport(user, query);
    res
      .status(200)
      .set({
        'content-type': file.contentType,
        'content-disposition': `attachment; filename="${file.filename}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      })
      .send(file.content);
  }

  @Get('audit')
  async audit(@Query() query: Record<string, unknown>) {
    const data = await this.wallet.adminAudit(query);
    return { data: data.entries, meta: data };
  }
}
