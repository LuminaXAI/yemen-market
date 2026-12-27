import {
  Body, Controller, Get, HttpCode, Param, Patch, Post, Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { StockCountService } from './stock-count.service';

/**
 * الدفعة 58: جرد مخزون البائع وحده لمتجره (غيره 404، أدوار
 * خاطئة 403، بلا جلسة 401). لا مسار إدارة في هذه الدفعة؛
 * التدقيق يدخل الموحد بمصدر stock_count.
 */
@Controller('seller/inventory/stock-counts')
@UseGuards(AuthGuard, RolesGuard)
@Roles('seller')
export class StockCountController {
  constructor(private readonly service: StockCountService) {}

  @Post()
  async create(@CurrentUser() user: AuthPrincipal, @Body() body: unknown) {
    return { data: await this.service.create(user, body) };
  }

  @Get()
  async list(
    @CurrentUser() user: AuthPrincipal,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.list(user, { status, limit });
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthPrincipal, @Param('id') id: string) {
    return { data: await this.service.get(user, id) };
  }

  @Patch(':id/counts')
  async counts(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.updateCounts(user, id, body) };
  }

  @Post(':id/refresh-snapshot')
  @HttpCode(200)
  async refresh(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.refresh(user, id, body) };
  }

  @Post(':id/apply')
  @HttpCode(200)
  async apply(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.apply(user, id, body) };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.service.cancel(user, id, body) };
  }
}
