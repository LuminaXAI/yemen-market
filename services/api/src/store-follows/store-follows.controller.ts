import {
  Body, Controller, Delete, Get, Param, Patch, Post, UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { StoreFollowsService } from './store-follows.service';

/** متابعة متاجر العميل وحده (الدفعة 60): غير العميل 403 وبلا دخول 401. */
@Controller('customer')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class StoreFollowsController {
  constructor(private readonly follows: StoreFollowsService) {}

  @Get('store-follows')
  async list(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.follows.listFollows(user) };
  }

  @Get('store-follows/:sellerId')
  async status(
    @CurrentUser() user: AuthPrincipal,
    @Param('sellerId') sellerId: string,
  ) {
    return { data: await this.follows.followStatus(user, sellerId) };
  }

  @Post('store-follows')
  async follow(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.follows.follow(user, body) };
  }

  @Patch('store-follows/:sellerId')
  async setNotificationsMuted(
    @CurrentUser() user: AuthPrincipal,
    @Param('sellerId') sellerId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.follows.setNotificationsMuted(user, sellerId, body),
    };
  }

  /** الدفعة 99: كتم/إلغاء كتم كل المتاجر المتابَعة جماعياً. */
  @Patch('store-follows')
  async setAllNotificationsMuted(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return {
      data: await this.follows.setAllNotificationsMuted(user, body),
    };
  }

  /** الدفعة 94: إلغاء متابعة كل المتاجر دفعة واحدة. */
  @Delete('store-follows')
  async unfollowAll(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.follows.unfollowAll(user, body) };
  }

  @Delete('store-follows/:sellerId')
  async unfollow(
    @CurrentUser() user: AuthPrincipal,
    @Param('sellerId') sellerId: string,
  ) {
    return { data: await this.follows.unfollow(user, sellerId) };
  }
}
