import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { OrdersService } from './orders.service';
import { Order } from './orders.types';

/**
 * الطلبات محمية كلها بالهوية:
 * - الإنشاء للعميل فقط، والتتبع لصاحب الطلب (أو بائع عناصره/الإدارة).
 * - انتقالات الحالة للإدارة والبائع حسب القواعد في الخدمة.
 * - الإلغاء لصاحب الطلب أو الإدارة. السائق لا وصول له قبل مرحلة التوصيل.
 */
@Controller('orders')
@UseGuards(AuthGuard, RolesGuard)
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post()
  @Roles('customer')
  async createOrder(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ): Promise<{ data: Order }> {
    return { data: await this.ordersService.createOrder(user, body) };
  }

  @Get()
  @Roles('customer', 'seller', 'admin')
  async listOrders(
    @CurrentUser() user: AuthPrincipal,
    @Query('status') status?: string,
    @Query('phone') phone?: string,
  ): Promise<{ data: Order[]; meta: { count: number } }> {
    const data = await this.ordersService.listOrders(user, { status, phone });
    return { data, meta: { count: data.length } };
  }

  @Get(':id')
  @Roles('customer', 'seller', 'admin')
  async getOrder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ data: Order }> {
    return { data: await this.ordersService.getOrder(user, id) };
  }

  @Patch(':id/status')
  @Roles('seller', 'admin')
  async updateStatus(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: { status?: unknown } | null,
  ): Promise<{ data: Order }> {
    return { data: await this.ordersService.updateStatus(user, id, body?.status) };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles('customer', 'admin')
  async cancelOrder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ data: Order }> {
    return { data: await this.ordersService.cancelOrder(user, id) };
  }
}
