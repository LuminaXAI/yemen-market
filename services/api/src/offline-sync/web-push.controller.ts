import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { WebPushService } from './web-push.service';

/**
 * تجهيز Web Push لكل دور (الدفعة 27) تحت مسارات الإشعارات القائمة
 * حتى تمر عبر BFF الواجهات الأربع. بلا مفاتيح VAPID: حالة معطلة
 * موسومة واشتراك مرفوض 503، ولا وصول مدّعى.
 */
@Controller('notifications/web-push')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer', 'seller', 'admin', 'driver')
export class WebPushController {
  constructor(private readonly webPush: WebPushService) {}

  @Get('status')
  async status(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.webPush.status(user) };
  }

  @Post('subscribe')
  @HttpCode(200)
  async subscribe(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.webPush.subscribe(user, body) };
  }

  @Post('unsubscribe')
  @HttpCode(200)
  async unsubscribe(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.webPush.unsubscribe(user, body) };
  }
}
