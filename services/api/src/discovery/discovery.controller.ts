import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { DiscoveryService } from './discovery.service';

/** مفضلة ومقارنة العميل وحده (الدفعة 17): غير العميل 403 وبلا دخول 401. */
@Controller('customer')
@UseGuards(AuthGuard, RolesGuard)
@Roles('customer')
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Get('favorites')
  async listFavorites(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.discovery.listFavorites(user) };
  }

  @Post('favorites')
  async addFavorite(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.discovery.addFavorite(user, body) };
  }

  // الدفعة 92: مسح مفضلتي كلها بعدم تكرار وتدقيق.
  @Delete('favorites')
  @HttpCode(200)
  async clearFavorites(
    @CurrentUser() user: AuthPrincipal, @Body() body: unknown,
  ) {
    return { data: await this.discovery.clearFavorites(user, body) };
  }

  @Delete('favorites/:productId')
  async removeFavorite(
    @CurrentUser() user: AuthPrincipal,
    @Param('productId') productId: string,
  ) {
    return { data: await this.discovery.removeFavorite(user, productId) };
  }

  @Get('compare')
  async listCompare(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.discovery.listCompare(user) };
  }

  @Post('compare')
  async addCompare(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.discovery.addCompare(user, body) };
  }

  @Delete('compare')
  async clearCompare(@CurrentUser() user: AuthPrincipal) {
    return { data: await this.discovery.clearCompare(user) };
  }

  @Delete('compare/:productId')
  async removeCompare(
    @CurrentUser() user: AuthPrincipal,
    @Param('productId') productId: string,
  ) {
    return { data: await this.discovery.removeCompare(user, productId) };
  }
}
