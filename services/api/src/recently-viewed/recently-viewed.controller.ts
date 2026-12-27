import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { RecentlyViewedService } from './recently-viewed.service';

/** «شاهدته مؤخراً» للعميل وحده (الدفعة 68): غير العميل 403 وبلا دخول 401. */
@Controller('customer/recently-viewed')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class RecentlyViewedController {
  constructor(private readonly viewed: RecentlyViewedService) {}

  @Get()
  async list(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.viewed.list(user) };
  }

  @Post()
  @HttpCode(200)
  async record(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.viewed.record(user, body) };
  }

  @Patch('preference')
  async setPaused(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.viewed.setPaused(user, body) };
  }

  @Delete()
  async clear(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.viewed.clear(user) };
  }

  @Delete(':productId')
  async remove(
    @CurrentUser() user: AuthPrincipal,
    @Param('productId') productId: string,
  ) {
    return { data: await this.viewed.remove(user, productId) };
  }
}
