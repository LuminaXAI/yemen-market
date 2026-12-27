import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Patch,
  Post, Put, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { MAX_IMAGE_BYTES } from '../product-images/image-processing';
import { SupportService } from './support.service';

/** قراءة جسم ثنائي بحد صارم لرفع صور الدعم الموقّع. */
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
          'ATTACHMENT_TOO_LARGE',
          `حجم الصورة يتجاوز الحد الأقصى ${MAX_IMAGE_BYTES / (1024 * 1024)} ميغابايت`,
          `Image exceeds the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit`,
        );
      }
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof Error && 'getStatus' in error) throw error;
    throw bilingualError(
      HttpStatus.BAD_REQUEST,
      'ATTACHMENT_UPLOAD_INTERRUPTED',
      'انقطع رفع الصورة؛ حاول مجدداً برابط رفع جديد',
      'Image upload was interrupted; retry with a new upload link',
    );
  }
  return Buffer.concat(chunks);
}

/**
 * دعم ومحادثات طلب (الدفعة 22): عميل يفتح ويتابع محادثاته، بائع
 * مدعو يرد بلا بيانات عميل حساسة، وإدارة دعم بصلاحيات فرعية
 * مصنّفة في حارس الدفعة 18. سائق ممنوع من كل هذه المسارات.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('support/policy')
  @Roles('customer', 'seller', 'admin')
  async policy() {
    return { data: await this.support.getPolicy() };
  }

  // عميل
  @Post('customer/support/conversations')
  @HttpCode(201)
  @Roles('customer')
  async createConversation(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.support.createConversation(user, body, key) };
  }

  @Get('customer/support/conversations')
  @Roles('customer')
  async customerConversations(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.support.listConversations(user, query);
  }

  /** الدفعة 117: تعليم كل محادثاتي مقروءة دفعة واحدة. */
  @Post('customer/support/conversations/read-all')
  @HttpCode(200)
  @Roles('customer')
  async customerReadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.markAllRead(user, body) };
  }

  /** الدفعة 131: تعليم كل محادثاتي غير مقروءة. */
  @Post('customer/support/conversations/unread-all')
  @HttpCode(200)
  @Roles('customer')
  async customerUnreadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.markAllUnread(user, body) };
  }

  @Get('customer/support/conversations/:id')
  @Roles('customer')
  async customerConversation(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.support.getConversation(user, id, query) };
  }

  @Post('customer/support/conversations/:id/messages')
  @HttpCode(201)
  @Roles('customer')
  async customerMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown, @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.support.sendMessage(user, id, body, key) };
  }

  @Post('customer/support/conversations/:id/read')
  @HttpCode(200)
  @Roles('customer')
  async customerRead(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.support.markRead(user, id) };
  }

  @Post('customer/support/conversations/:id/close')
  @HttpCode(200)
  @Roles('customer')
  async customerClose(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.close(user, id, body) };
  }

  @Post('customer/support/conversations/:id/reopen')
  @HttpCode(200)
  @Roles('customer')
  async customerReopen(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.reopen(user, id, body) };
  }

  @Post('customer/support/conversations/:id/invite-seller')
  @HttpCode(200)
  @Roles('customer')
  async customerInviteSeller(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.inviteSeller(user, id, body) };
  }

  @Post('customer/support/conversations/:id/attachments/upload-intent')
  @HttpCode(201)
  @Roles('customer')
  async customerAttachmentIntent(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.createAttachmentIntent(user, id, body) };
  }

  // بائع مدعو فقط
  @Get('seller/support/conversations')
  @Roles('seller')
  async sellerConversations(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.support.listConversations(user, query);
  }

  /** الدفعة 117: تعليم كل محادثاتي المدعوّ إليها مقروءة. */
  @Post('seller/support/conversations/read-all')
  @HttpCode(200)
  @Roles('seller')
  async sellerReadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.markAllRead(user, body) };
  }

  /** الدفعة 131: تعليم كل مدعوّاتي غير مقروءة. */
  @Post('seller/support/conversations/unread-all')
  @HttpCode(200)
  @Roles('seller')
  async sellerUnreadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.markAllUnread(user, body) };
  }

  @Get('seller/support/conversations/:id')
  @Roles('seller')
  async sellerConversation(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.support.getConversation(user, id, query) };
  }

  @Post('seller/support/conversations/:id/messages')
  @HttpCode(201)
  @Roles('seller')
  async sellerMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown, @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.support.sendMessage(user, id, body, key) };
  }

  @Post('seller/support/conversations/:id/read')
  @HttpCode(200)
  @Roles('seller')
  async sellerRead(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.support.markRead(user, id) };
  }

  @Post('seller/support/conversations/:id/attachments/upload-intent')
  @HttpCode(201)
  @Roles('seller')
  async sellerAttachmentIntent(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.createAttachmentIntent(user, id, body) };
  }

  // إدارة دعم (صلاحيات فرعية في الحارس)
  @Get('admin/support/conversations')
  @Roles('admin')
  async adminConversations(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.support.listConversations(user, query);
  }

  /** الدفعة 117: تعليم كل محادثات الدعم مقروءة لي. */
  @Post('admin/support/conversations/read-all')
  @HttpCode(200)
  @Roles('admin')
  async adminReadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.markAllRead(user, body) };
  }

  /** الدفعة 131: تعليم كل محادثات الدعم غير مقروءة. */
  @Post('admin/support/conversations/unread-all')
  @HttpCode(200)
  @Roles('admin')
  async adminUnreadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.markAllUnread(user, body) };
  }

  @Get('admin/support/conversations/:id')
  @Roles('admin')
  async adminConversation(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
  ) {
    return { data: await this.support.getConversation(user, id, query) };
  }

  @Post('admin/support/conversations/:id/messages')
  @HttpCode(201)
  @Roles('admin')
  async adminMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown, @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.support.sendMessage(user, id, body, key) };
  }

  @Post('admin/support/conversations/:id/read')
  @HttpCode(200)
  @Roles('admin')
  async adminRead(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.support.markRead(user, id) };
  }

  @Post('admin/support/conversations/:id/assign')
  @HttpCode(200)
  @Roles('admin')
  async adminAssign(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.assign(user, id, body) };
  }

  @Post('admin/support/conversations/:id/request-customer')
  @HttpCode(200)
  @Roles('admin')
  async adminRequestCustomer(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.requestCustomer(user, id, body) };
  }

  @Post('admin/support/conversations/:id/request-seller')
  @HttpCode(200)
  @Roles('admin')
  async adminRequestSeller(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.requestSeller(user, id, body) };
  }

  @Post('admin/support/conversations/:id/resolve')
  @HttpCode(200)
  @Roles('admin')
  async adminResolve(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.resolve(user, id, body) };
  }

  @Post('admin/support/conversations/:id/close')
  @HttpCode(200)
  @Roles('admin')
  async adminClose(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.close(user, id, body) };
  }

  @Post('admin/support/conversations/:id/reopen')
  @HttpCode(200)
  @Roles('admin')
  async adminReopen(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.reopen(user, id, body) };
  }

  @Post('admin/support/conversations/:id/invite-seller')
  @HttpCode(200)
  @Roles('admin')
  async adminInviteSeller(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.inviteSeller(user, id, body) };
  }

  @Post('admin/support/conversations/:id/remove-seller')
  @HttpCode(200)
  @Roles('admin')
  async adminRemoveSeller(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.removeSeller(user, id, body) };
  }

  @Post('admin/support/conversations/:id/messages/:messageId/hide')
  @HttpCode(200)
  @Roles('admin')
  async adminHideMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Param('messageId') messageId: string, @Body() body: unknown,
  ) {
    return { data: await this.support.hideMessage(user, id, messageId, body, true) };
  }

  @Post('admin/support/conversations/:id/messages/:messageId/restore')
  @HttpCode(200)
  @Roles('admin')
  async adminRestoreMessage(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Param('messageId') messageId: string, @Body() body: unknown,
  ) {
    return { data: await this.support.hideMessage(user, id, messageId, body, false) };
  }

  @Post('admin/support/conversations/:id/attachments/upload-intent')
  @HttpCode(201)
  @Roles('admin')
  async adminAttachmentIntent(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.createAttachmentIntent(user, id, body) };
  }

  @Get('admin/support/templates')
  @Roles('admin')
  async adminTemplates(@Query() query: Record<string, string | undefined>) {
    const data = await this.support.listTemplates(query);
    return { data, meta: { count: data.length } };
  }

  @Post('admin/support/templates')
  @HttpCode(201)
  @Roles('admin')
  async adminCreateTemplate(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.createTemplate(user, body) };
  }

  /** الدفعة 149: نسخ قالب رد بعنوان جديد معطَّلاً. */
  @Post('admin/support/templates/:id/duplicate')
  @HttpCode(201)
  @Roles('admin')
  async adminDuplicateTemplate(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.duplicateTemplate(user, id, body) };
  }

  @Patch('admin/support/templates/:id')
  @Roles('admin')
  async adminUpdateTemplate(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.updateTemplate(user, id, body) };
  }

  @Post('admin/support/templates/:id/deactivate')
  @HttpCode(200)
  @Roles('admin')
  async adminDeactivateTemplate(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.setTemplateActive(user, id, body, false) };
  }

  @Post('admin/support/templates/:id/activate')
  @HttpCode(200)
  @Roles('admin')
  async adminActivateTemplate(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.support.setTemplateActive(user, id, body, true) };
  }

  @Get('admin/support/policy')
  @Roles('admin')
  async adminPolicy() {
    return { data: await this.support.getPolicy() };
  }

  @Patch('admin/support/policy')
  @Roles('admin')
  async adminUpdatePolicy(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.support.updatePolicy(user, body) };
  }

  @Post('admin/support/escalations/run')
  @HttpCode(200)
  @Roles('admin')
  async adminEscalations(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.support.runEscalationSweep(user) };
  }

  @Post('admin/support/attachments/cleanup')
  @HttpCode(200)
  @Roles('admin')
  async adminCleanupAttachments(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.support.cleanupAttachments(user) };
  }
}

/** رفع صورة دعم برابط موقّع قصير: الرابط نفسه هو الاعتماد. */
@Controller()
export class SignedSupportUploadController {
  constructor(private readonly support: SupportService) {}

  @Put('support-attachments/upload/:token')
  async upload(
    @Param('token') token: string, @Req() req: Request,
  ) {
    const buffer = await readRawBody(req);
    const data = await this.support.completeAttachmentUpload(
      token, buffer, req.headers['content-type'],
    );
    return { data };
  }
}

/** عرض صورة دعم برابط موقّع قصير فقط، بلا تخزين مؤقت. */
@Controller()
export class SupportAttachmentContentController {
  constructor(private readonly support: SupportService) {}

  @Get('support-attachments/:id/content')
  async content(
    @Param('id') id: string, @Query('token') token: string,
    @Res() res: Response,
  ) {
    const { data, mimeType } = await this.support.getAttachmentContent(id, token ?? '');
    res.setHeader('content-type', mimeType);
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'none'; sandbox");
    res.send(data);
  }
}
