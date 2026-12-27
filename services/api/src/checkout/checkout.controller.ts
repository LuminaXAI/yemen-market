import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard, CurrentUser, Roles, RolesGuard } from '../auth/auth.guard';
import { AuthPrincipal } from '../auth/auth.types';
import { Order } from '../orders/orders.types';
import { CheckoutService } from './checkout.service';
import { ReorderService } from './reorder.service';
import { ReorderResult } from './reorder.types';
import {
  CartSummary,
  CouponAuditEntry,
  CustomerAddress,
  FirstOrderCouponStatus,
} from './checkout.types';

/**
 * الدفعة 4 — سلة العميل وعناوينه وإتمام COD وكوبون أول طلب.
 * كلها للعميل المسجّل فقط (سلة/عناوين معزولة لكل عميل)،
 * وسجل تدقيق الكوبونات للإدارة فقط.
 */
@Controller()
@UseGuards(AuthGuard, RolesGuard)
export class CheckoutController {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly reorderService: ReorderService,
  ) {}

  @Get('cart')
  @Roles('customer')
  async getCart(
    @CurrentUser() user: AuthPrincipal,
    @Query('addressId') addressId?: string,
    @Query('couponCode') couponCode?: string,
  ): Promise<{ data: CartSummary }> {
    return { data: await this.checkout.getCart(user, { addressId, couponCode }) };
  }

  @Post('cart/items')
  @Roles('customer')
  async addItem(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ): Promise<{ data: CartSummary }> {
    return { data: await this.checkout.addItem(user, body) };
  }

  @Patch('cart/items/:productId/:variantId')
  @Roles('customer')
  async updateItem(
    @CurrentUser() user: AuthPrincipal,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
    @Body() body: unknown,
  ): Promise<{ data: CartSummary }> {
    return {
      data: await this.checkout.updateItemQuantity(user, productId, variantId, body),
    };
  }

  @Delete('cart/items/:productId/:variantId')
  @Roles('customer')
  async removeItem(
    @CurrentUser() user: AuthPrincipal,
    @Param('productId') productId: string,
    @Param('variantId') variantId: string,
  ): Promise<{ data: CartSummary }> {
    return { data: await this.checkout.removeItem(user, productId, variantId) };
  }

  @Delete('cart')
  @Roles('customer')
  async clearCart(
    @CurrentUser() user: AuthPrincipal,
  ): Promise<{ data: CartSummary }> {
    return { data: await this.checkout.clearCart(user) };
  }

  @Get('customer/addresses')
  @Roles('customer')
  async listAddresses(
    @CurrentUser() user: AuthPrincipal,
  ): Promise<{ data: CustomerAddress[]; meta: { count: number } }> {
    const data = await this.checkout.listAddresses(user);
    return { data, meta: { count: data.length } };
  }

  @Post('customer/addresses')
  @Roles('customer')
  async createAddress(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ): Promise<{ data: CustomerAddress }> {
    return { data: await this.checkout.createAddress(user, body) };
  }

  /** الدفعة 111: حذف كل عناويني المحفوظة بتأكيد في الواجهة. */
  @Delete('customer/addresses')
  @Roles('customer')
  @HttpCode(200)
  async deleteAllAddresses(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ) {
    return { data: await this.checkout.deleteAllAddresses(user, body) };
  }

  @Get('customer/addresses/:id')
  @Roles('customer')
  async getAddress(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ data: CustomerAddress }> {
    return { data: await this.checkout.getAddress(user, id) };
  }

  @Patch('customer/addresses/:id')
  @Roles('customer')
  async updateAddress(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: CustomerAddress }> {
    return { data: await this.checkout.updateAddress(user, id, body) };
  }

  /** الدفعة 144: نسخ عنواني باسم جديد غير افتراضي. */
  @Post('customer/addresses/:id/duplicate')
  @Roles('customer')
  @HttpCode(201)
  async duplicateAddress(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.checkout.duplicateAddress(user, id, body) };
  }

  @Post('customer/addresses/:id/default')
  @HttpCode(200)
  @Roles('customer')
  async setDefaultAddress(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ data: CustomerAddress }> {
    return { data: await this.checkout.setDefaultAddress(user, id) };
  }

  @Delete('customer/addresses/:id')
  @Roles('customer')
  async deleteAddress(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
  ): Promise<{ data: CustomerAddress[]; meta: { count: number } }> {
    const data = await this.checkout.deleteAddress(user, id);
    return { data, meta: { count: data.length } };
  }

  @Post('checkout/preview')
  @HttpCode(200)
  @Roles('customer')
  async preview(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
  ): Promise<{ data: CartSummary }> {
    return { data: await this.checkout.preview(user, body) };
  }

  /**
   * إتمام طلب COD من السلة. ترويسة Idempotency-Key اختيارية:
   * إعادة الإرسال بنفس المفتاح ونفس الجسم ترجع الطلب نفسه (200)
   * بدل إنشاء طلب مكرر؛ ونفس المفتاح بجسم مختلف 409.
   */
  @Post('checkout')
  @Roles('customer')
  async checkoutOrder(
    @CurrentUser() user: AuthPrincipal,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: Order; meta: { idempotentReplay: boolean } }> {
    const { order, idempotentReplay } = await this.checkout.checkout(
      user,
      body,
      idempotencyKey,
    );
    res.status(idempotentReplay ? 200 : 201);
    return { data: order, meta: { idempotentReplay } };
  }

  /**
   * الدفعة 57 — إعادة طلب سابق يملكه العميل إلى سلته الحالية:
   * إضافة/دمج بالأسعار الحالية وحدود السلة والمخزون، نتيجة
   * صريحة لكل عنصر، بلا إنشاء طلب أو حجز أو دفع. مفتاح عدم
   * تكرار اختياري في الجسم: إعادة بنفس المفتاح والطلب ترجع
   * النتيجة الأصلية replayed بلا كمية ثانية، ولطلب مختلف 409.
   */
  @Post('orders/:id/reorder')
  @HttpCode(200)
  @Roles('customer')
  async reorder(
    @CurrentUser() user: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ data: ReorderResult }> {
    return { data: await this.reorderService.reorder(user, id, body) };
  }

  @Get('coupons/first-order')
  @Roles('customer')
  async firstOrderCoupon(
    @CurrentUser() user: AuthPrincipal,
  ): Promise<{ data: FirstOrderCouponStatus }> {
    return { data: await this.checkout.firstOrderCouponStatus(user) };
  }

  @Get('admin/coupons/audit')
  @Roles('admin')
  async couponAudit(): Promise<{
    data: CouponAuditEntry[];
    meta: { count: number };
  }> {
    const data = await this.checkout.listCouponAudit();
    return { data, meta: { count: data.length } };
  }
}
