import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { NotificationsService } from './notifications.service';

/**
 * الدفعة 24: مركز إشعارات موحد لكل دور وتفضيلات داخلية، وإدارة
 * فشل Outbox وقوالب بصلاحيات فرعية مصنّفة في حارس الدفعة 18.
 * المسارات القديمة GET /notifications وPOST /notifications/:id/read
 * انتقلت هنا بنفس العقد موسّعة؛ عزل الحساب خادمي (الغير 404).
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('notifications')
  @Roles('customer', 'seller', 'admin', 'driver')
  list(
    @CurrentUser() user: AuthPrincipal,
    @Query() query: Record<string, string | undefined>,
  ) {
    return this.notifications.list(user, query);
  }

  @Get('notifications/unread-count')
  @Roles('customer', 'seller', 'admin', 'driver')
  async unreadCount(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.notifications.unreadCount(user) };
  }

  @Get('notifications/preferences')
  @Roles('customer', 'seller', 'admin', 'driver')
  async preferences(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.notifications.getPreferences(user) };
  }

  @Put('notifications/preferences')
  @Roles('customer', 'seller', 'admin', 'driver')
  async updatePreferences(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.updatePreferences(user, body) };
  }

  @Get('notifications/digest')
  @Roles('customer', 'seller', 'admin', 'driver')
  async digest(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.notifications.digest(user) };
  }

  @Post('notifications/digest/run')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async runDigest(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.notifications.runDigest(user) };
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async readAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.readAll(user, body) };
  }

  /** الدفعة 112: تعليم كل إشعاراتي الظاهرة غير مقروءة. */
  @Post('notifications/unread-all')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async unreadAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.unreadAll(user, body) };
  }

  @Post('notifications/archive-read')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async archiveRead(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.archiveRead(user, body) };
  }

  /** الدفعة 132: أرشفة كل إشعاراتي الظاهرة غير المقروءة. */
  @Post('notifications/archive-unread')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async archiveUnread(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.archiveUnread(user, body) };
  }

  /** الدفعة 106: أرشفة كل إشعاراتي الظاهرة. */
  @Post('notifications/archive-all')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async archiveAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.archiveAll(user, body) };
  }

  /** الدفعة 105: إلغاء أرشفة كل إشعاراتي المؤرشفة. */
  @Post('notifications/unarchive-all')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async unarchiveAll(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.unarchiveAll(user, body) };
  }

  /** الدفعة 138: حذف كل إشعاراتي المؤرشفة الظاهرة. */
  @Delete('notifications/archived')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async deleteArchived(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.notifications.deleteArchived(user, body) };
  }

  /** الدفعة 140: حذف إشعاري الظاهر الواحد نهائياً. */
  @Delete('notifications/:id')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async deleteOne(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return { data: await this.notifications.deleteOne(user, id, body) };
  }

  @Get('notifications/:id')
  @Roles('customer', 'seller', 'admin', 'driver')
  async getOne(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.notifications.getOne(user, id) };
  }

  @Post('notifications/:id/read')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async markRead(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.notifications.markRead(user, id) };
  }

  @Post('notifications/:id/unread')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async markUnread(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.notifications.markUnread(user, id) };
  }

  @Post('notifications/:id/archive')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async archive(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.notifications.archive(user, id) };
  }

  @Post('notifications/:id/unarchive')
  @HttpCode(200)
  @Roles('customer', 'seller', 'admin', 'driver')
  async unarchive(
    @CurrentUser() user: AuthPrincipal, @Param('id') id: string,
  ) {
    return { data: await this.notifications.unarchive(user, id) };
  }

  // إدارة فشل الإشعارات وقوالبها (صلاحيات فرعية في الحارس)
  @Get('admin/notifications/outbox')
  @Roles('admin')
  adminOutbox(@Query() query: Record<string, string | undefined>) {
    return this.notifications.adminOutbox(query);
  }

  @Post('admin/notifications/outbox/:id/retry')
  @HttpCode(200)
  @Roles('admin')
  async adminRetry(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return {
      data: await this.notifications.adminRetryOutbox(user, id, body),
    };
  }

  @Get('admin/notifications/templates')
  @Roles('admin')
  async adminTemplates(
    @Query() query: Record<string, string | undefined>,
  ) {
    const data = await this.notifications.adminListTemplates(query);
    return { data, meta: { count: data.length } };
  }

  @Post('admin/notifications/templates')
  @HttpCode(201)
  @Roles('admin')
  async adminCreateTemplate(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return {
      data: await this.notifications.adminCreateTemplate(user, body),
    };
  }

  /** الدفعة 151: نسخ قالب إشعار معطَّلاً بمفتاح جديد. */
  @Post('admin/notifications/templates/:id/duplicate')
  @HttpCode(201)
  @Roles('admin')
  async adminDuplicateTemplate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return {
      data: await this.notifications.adminDuplicateTemplate(user, id, body),
    };
  }

  @Patch('admin/notifications/templates/:id')
  @Roles('admin')
  async adminUpdateTemplate(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return {
      data: await this.notifications.adminUpdateTemplate(user, id, body),
    };
  }

  @Post('admin/notifications/templates/:id/preview')
  @HttpCode(200)
  @Roles('admin')
  async adminPreview(
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return {
      data: await this.notifications.adminPreviewTemplate(id, body),
    };
  }

  @Post('admin/notifications/templates/:id/send-test')
  @HttpCode(200)
  @Roles('admin')
  async adminSendTest(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string, @Body() body: unknown,
  ) {
    return {
      data: await this.notifications.adminSendTemplateTest(user, id, body),
    };
  }

  @Get('admin/notifications/audit')
  @Roles('admin')
  adminAudit(@Query() query: Record<string, string | undefined>) {
    return this.notifications.adminAudit(query);
  }
}
