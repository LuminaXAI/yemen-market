import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { CatalogService } from '../catalog/catalog.service';
import { bilingualError } from '../common/errors';
import { normalizeYemeniPhone } from '../common/phone';
import {
  ORDERS_REPOSITORY,
  OrdersRepository,
} from '../orders/orders.repository';
import { PrismaService } from '../database/prisma.service';
import { formatClosureMoment } from '../seller-closure/closure-shared';
import {
  DeliveryWindow, parseDeliveryWindow, presentDeliveryWindow,
} from '../delivery-window/delivery-window-shared';
import { resolveDeliveryFee } from '../delivery-fees/delivery-fee-resolver';
import {
  OrdersService,
  throwOrderPlacementFailure,
} from '../orders/orders.service';
import { Order } from '../orders/orders.types';
import {
  REGIONS_REPOSITORY,
  RegionsRepository,
} from '../regions/regions.repository';
import {
  couponRejectMessage,
  evaluateCoupon,
} from '../promotions/promotions.types';
import {
  LoyaltyReject,
  ensureLoyaltyRules,
  evaluateRedeem,
  loyaltyBalances,
  loyaltyScopeIsDemo,
  maxRedeemPoints,
  scopeAppliesToCustomer,
} from '../loyalty/loyalty-ledger';
import {
  WalletReject,
  ensureWalletRules,
  evaluateWalletSpend,
  walletBalances,
  walletScopeApplies,
  walletScopeIsDemo,
} from '../wallet/wallet-ledger';
import {
  CHECKOUT_REPOSITORY,
  CartMutationResult,
  CheckoutRepository,
} from './checkout.repository';
import {
  BilingualWarning,
  Cart,
  CartLineView,
  CartSummary,
  CouponEvaluation,
  FIRST_ORDER_COUPON_CODE,
  CouponRule,
  CustomerAddress,
  FirstOrderCouponStatus,
  IDEMPOTENCY_COMPLETED_TTL_MS,
  MAX_ADDRESSES_PER_CUSTOMER,
  MAX_CART_LINES,
  MAX_CART_TOTAL_QTY,
  MAX_QTY_PER_LINE,
} from './checkout.types';

export const CHECKOUT_CLOCK = 'CHECKOUT_CLOCK';
export type CheckoutClock = () => number;

function badRequest(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.NOT_FOUND, code, ar, en);
}

function assertObject(input: unknown, code: string, ar: string, en: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw badRequest(code, ar, en);
  }
  return input as Record<string, unknown>;
}

function rejectUnknownFields(
  dto: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(dto)) {
    if (!allowed.includes(key)) {
      throw badRequest('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}

function requiredString(
  value: unknown,
  min: number,
  max: number,
  code: string,
  ar: string,
  en: string,
): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < min || text.length > max) throw badRequest(code, ar, en);
  return text;
}

function optionalString(
  value: unknown,
  max: number,
  code: string,
  ar: string,
  en: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim().length > max) {
    throw badRequest(code, ar, en);
  }
  return value.trim() || undefined;
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,31}$/;

@Injectable()
export class CheckoutService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
    @Inject(CHECKOUT_REPOSITORY)
    private readonly repository: CheckoutRepository,
    @Inject(ORDERS_REPOSITORY)
    private readonly ordersRepository: OrdersRepository,
    @Inject(REGIONS_REPOSITORY)
    private readonly regions: RegionsRepository,
    @Inject(CHECKOUT_CLOCK) private readonly clock: CheckoutClock,
    private readonly prisma: PrismaService,
  ) {}

  // ---------- السلة ----------

  async getCart(
    actor: AuthPrincipal,
    options: {
      addressId?: string; couponCode?: string;
      loyaltyPointsToRedeem?: number;
    } = {},
  ): Promise<CartSummary> {
    const address = await this.resolveAddress(actor, options.addressId);
    return this.buildSummary(
      actor, address, options.couponCode, undefined,
      options.loyaltyPointsToRedeem,
    );
  }

  async addItem(actor: AuthPrincipal, input: unknown): Promise<CartSummary> {
    const dto = assertObject(input, 'INVALID_CART_ITEM', 'بيانات عنصر السلة غير صالحة', 'Invalid cart item');
    rejectUnknownFields(dto, ['productId', 'variantId', 'quantity']);
    const productId = requiredString(dto.productId, 1, 100, 'INVALID_CART_ITEM', 'المنتج غير صالح', 'Invalid product');
    const variantId = requiredString(dto.variantId, 1, 100, 'INVALID_CART_ITEM', 'المتغير غير صالح', 'Invalid variant');
    const quantity = dto.quantity === undefined ? 1 : dto.quantity;
    this.assertQuantity(quantity);

    // منشور ونشط فقط — getVariant يرفض المسودة/الموقوف/المحذوف/المعطّل بـ404.
    const lookup = await this.catalog.getVariant(productId, variantId);

    // DB-4: الدمج وحدود 20/50/100 والمخزون داخل عملية المستودع الذرية،
    // فإضافتان متزامنتان لا تفقد إحداهما الأخرى ولا تتجاوزان حداً.
    const result = await this.repository.addCartItem({
      customerId: actor.userId,
      item: {
        productId,
        variantId,
        productNameAr: lookup.product.nameAr,
        productNameEn: lookup.product.nameEn,
        variantNameAr: lookup.variant.nameAr,
        variantNameEn: lookup.variant.nameEn,
        sellerId: lookup.product.sellerId,
        unitPriceAtAddYer: lookup.unitPriceYer,
      },
      quantity: quantity as number,
      stockLimit: lookup.variant.stock,
      nowMs: this.clock(),
    });
    this.assertCartMutation(result);
    return this.getCart(actor);
  }

  async updateItemQuantity(
    actor: AuthPrincipal,
    productId: string,
    variantId: string,
    input: unknown,
  ): Promise<CartSummary> {
    const dto = assertObject(input, 'INVALID_CART_ITEM', 'بيانات عنصر السلة غير صالحة', 'Invalid cart item');
    rejectUnknownFields(dto, ['quantity']);
    const quantity = dto.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 0) {
      throw badRequest('INVALID_QUANTITY', 'الكمية يجب أن تكون عدداً صحيحاً غير سالب', 'Quantity must be a non-negative integer');
    }
    // الزيادة تحتاج تحقق مخزون لحظياً؛ الإنقاص مسموح دائماً حتى لو أُخفي
    // المنتج. لقطة القراءة تقرر جلب المخزون، والحدود تُفرض ذرياً بعدها.
    let stockLimit: number | undefined;
    if (quantity > 0) {
      const cart = await this.loadCart(actor.userId);
      const line = cart.items.find(
        (i) => i.productId === productId && i.variantId === variantId,
      );
      if (line && quantity > line.quantity && quantity <= MAX_QTY_PER_LINE) {
        const lookup = await this.catalog.getVariant(productId, variantId);
        stockLimit = lookup.variant.stock;
      }
    }
    const result = await this.repository.setCartItemQuantity({
      customerId: actor.userId,
      productId,
      variantId,
      quantity,
      stockLimit,
      nowMs: this.clock(),
    });
    this.assertCartMutation(result);
    return this.getCart(actor);
  }

  async removeItem(
    actor: AuthPrincipal,
    productId: string,
    variantId: string,
  ): Promise<CartSummary> {
    const result = await this.repository.removeCartItem(
      actor.userId,
      productId,
      variantId,
      this.clock(),
    );
    this.assertCartMutation(result);
    return this.getCart(actor);
  }

  async clearCart(actor: AuthPrincipal): Promise<CartSummary> {
    await this.repository.clearCart(actor.userId, this.clock());
    return this.getCart(actor);
  }

  /** ترجمة رفض عملية السلة الذرية إلى أخطاء API نفسها حرفياً. */
  private assertCartMutation(result: CartMutationResult): void {
    if (result.ok) return;
    switch (result.reason) {
      case 'not_found':
        throw notFound('CART_ITEM_NOT_FOUND', 'هذا العنصر ليس في سلتك', 'This item is not in your cart');
      case 'invalid_quantity':
        throw badRequest(
          'INVALID_QUANTITY',
          `الكمية يجب أن تكون عدداً صحيحاً بين 1 و${MAX_QTY_PER_LINE}`,
          `Quantity must be an integer between 1 and ${MAX_QTY_PER_LINE}`,
        );
      case 'quantity_limit':
        throw badRequest(
          'QUANTITY_LIMIT_EXCEEDED',
          `الحد الأقصى ${MAX_QTY_PER_LINE} من المنتج الواحد في الطلب التجريبي`,
          `Maximum ${MAX_QTY_PER_LINE} of one product per pilot order`,
        );
      case 'line_limit':
        throw badRequest(
          'CART_LINE_LIMIT_EXCEEDED',
          `الحد الأقصى ${MAX_CART_LINES} منتجاً مختلفاً في السلة`,
          `Maximum ${MAX_CART_LINES} different products in the cart`,
        );
      case 'total_limit':
        throw badRequest(
          'CART_QUANTITY_LIMIT_EXCEEDED',
          `الحد الأقصى ${MAX_CART_TOTAL_QTY} وحدة في السلة`,
          `Maximum ${MAX_CART_TOTAL_QTY} units in the cart`,
        );
      case 'out_of_stock':
        throw conflict('OUT_OF_STOCK', 'هذا المنتج نافد حالياً', 'This product is out of stock');
      case 'insufficient_stock':
        throw conflict(
          'INSUFFICIENT_STOCK',
          `المخزون المتاح ${result.stock} فقط`,
          `Only ${result.stock} in stock`,
        );
    }
  }

  // ---------- العناوين ----------

  async listAddresses(actor: AuthPrincipal): Promise<CustomerAddress[]> {
    return this.repository.listAddresses(actor.userId);
  }

  async createAddress(actor: AuthPrincipal, input: unknown): Promise<CustomerAddress> {
    const fields = await this.validateAddressInput(input, true);
    // DB-4: حد 10 والافتراضي الواحد داخل عملية ذرية واحدة.
    const result = await this.repository.createAddress({
      address: {
        id: randomUUID(),
        customerId: actor.userId,
        label: fields.label,
        recipientName: fields.recipientName as string,
        phone: fields.phone as string,
        governorateCode: fields.governorateCode as string,
        districtCode: fields.districtCode as string,
        deliveryZoneId: fields.deliveryZoneId,
        neighborhood: fields.neighborhood,
        neighborhoodId: fields.neighborhoodId,
        street: fields.street as string,
        landmark: fields.landmark,
        notes: fields.notes,
      },
      wantDefault: fields.isDefault === true,
      nowMs: this.clock(),
    });
    if (!result.ok) {
      throw conflict(
        'ADDRESS_LIMIT_REACHED',
        `الحد الأقصى ${MAX_ADDRESSES_PER_CUSTOMER} عناوين محفوظة`,
        `Maximum ${MAX_ADDRESSES_PER_CUSTOMER} saved addresses`,
      );
    }
    return result.address;
  }

  async getAddress(actor: AuthPrincipal, id: string): Promise<CustomerAddress> {
    const address = await this.repository.getAddress(actor.userId, id);
    if (!address) {
      throw notFound('ADDRESS_NOT_FOUND', 'العنوان غير موجود', 'Address not found');
    }
    return address;
  }

  async updateAddress(
    actor: AuthPrincipal,
    id: string,
    input: unknown,
  ): Promise<CustomerAddress> {
    const existing = await this.getAddress(actor, id);
    const fields = await this.validateAddressInput(input, false, existing);
    const { isDefault, ...rest } = fields;
    const updated = await this.repository.updateAddress({
      customerId: actor.userId,
      id,
      fields: rest,
      // كما اليوم: isDefault=false في التعديل لا يلغي الافتراضي الحالي.
      makeDefault: isDefault === true,
      nowMs: this.clock(),
    });
    if (!updated) {
      throw notFound('ADDRESS_NOT_FOUND', 'العنوان غير موجود', 'Address not found');
    }
    return updated;
  }

  async setDefaultAddress(actor: AuthPrincipal, id: string): Promise<CustomerAddress> {
    const updated = await this.repository.setDefaultAddress(
      actor.userId,
      id,
      this.clock(),
    );
    if (!updated) {
      throw notFound('ADDRESS_NOT_FOUND', 'العنوان غير موجود', 'Address not found');
    }
    return updated;
  }

  async deleteAddress(actor: AuthPrincipal, id: string): Promise<CustomerAddress[]> {
    const remaining = await this.repository.deleteAddress(
      actor.userId,
      id,
      this.clock(),
    );
    if (!remaining) {
      throw notFound('ADDRESS_NOT_FOUND', 'العنوان غير موجود', 'Address not found');
    }
    return remaining;
  }

  /**
   * الدفعة 111: حذف كل عناوين العميل المحفوظة دفعة
   * واحدة. فحص الكود: حذف عنوان واحد ومسح المفضلة
   * (92) وحذف كل القوائم (107) قائمة، وحذف كل
   * العناوين غائب. العميل وحده لعناوينه بجسم صارم
   * فارغ؛ تُحذف كلها بما فيها الافتراضي نهائياً بلا
   * ترقية بديل (لا باقي)، ولقطات عناوين الطلبات
   * السابقة لا تُمسّ (لا FK من الطلب للعنوان) ولا
   * مساس بسلة أو طلبات أو قوائم. فراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ، وحذف
   * فعلي بتدقيق addresses_deleted_all بعدّاد
   * المحذوف ووجود افتراضي فقط (بلا اسم/هاتف/شارع).
   * قفل عناوين العميل نفسه (checkout:addresses)
   * يسلسل مع إنشاء/تعديل/حذف متزامن فأثر واحد
   * وتدقيق واحد، وفشل منتصف المعاملة rollback
   * للحذف وتدقيقه. الإتمام بعدها يطلب عنواناً
   * جديداً صراحة كما بلا عنوان أصلاً.
   */
  async deleteAllAddresses(actor: AuthPrincipal, input: unknown) {
    const dto = input === undefined || input === null
      ? {} : assertObject(
        input, 'INVALID_BODY', 'بيانات الطلب غير صالحة',
        'Invalid request body',
      );
    rejectUnknownFields(dto, []);
    const now = new Date(this.clock());
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:addresses:${actor.userId}`}))`;
      const rows = await tx.customerAddress.findMany({
        where: { customerId: actor.userId },
        select: { isDefault: true },
      });
      if (rows.length === 0) {
        return {
          deletedCount: 0, hadDefault: false,
          alreadyApplied: true,
        };
      }
      const hadDefault = rows.some((r) => r.isDefault);
      const deleted = await tx.customerAddress.deleteMany({
        where: { customerId: actor.userId },
      });
      const result = {
        deletedCount: deleted.count, hadDefault,
        alreadyApplied: false,
      };
      await tx.customerAddressAuditLog.create({
        data: {
          id: randomUUID(), customerId: actor.userId,
          action: 'addresses_deleted_all',
          deletedCount: deleted.count, hadDefault, at: now,
        },
      });
      return result;
    });
  }

  /**
   * الدفعة 144: نسخ العميل عنوانه المحفوظ
   * باسم جديد. فحص الكود: إنشاء/تعديل/
   * افتراضي/حذف عنوان وحذف الكل (111)
   * قائمة ونسخ عنوان غائب، فبُني لعمل
   * نسخة بيت/عمل بلا إعادة إدخال. العميل
   * وحده لعنوانه (غيره 404، أدوار خاطئة
   * 403 في المتحكم) بجسم صارم {label}
   * إلزامي 2–50 حرفاً ومختلف عن أسماء
   * عناوينه الحالية (بلا حساسية حالة)
   * فإعادة الإرسال 409 بلا نسخة ثانية.
   * النسخة غير افتراضية دائماً (الافتراضي
   * الحالي لا يُمسّ) وبنفس المستلم
   * والهاتف والمنطقة والشارع والعلامة
   * والملاحظات، وحد 10 عناوين كما
   * الإنشاء، ولقطات الطلبات لا تُمسّ.
   * قفل عناوين العميل نفسه يسلسل
   * التزامن مع إنشاء/حذف فنسخة وتدقيق
   * address_duplicated واحدين، وفشل
   * منتصف المعاملة rollback كامل.
   * تدقيق بعدّاد وحالة افتراضي فقط بلا
   * اسم أو هاتف أو شارع.
   */
  async duplicateAddress(actor: AuthPrincipal, id: string, input: unknown) {
    const dto = assertObject(
      input, 'INVALID_BODY', 'بيانات الطلب غير صالحة',
      'Invalid request body',
    );
    rejectUnknownFields(dto, ['label']);
    if (typeof dto.label !== 'string'
      || dto.label.trim().length < 2
      || dto.label.trim().length > 50) {
      throw bilingualError(
        HttpStatus.BAD_REQUEST, 'INVALID_ADDRESS_LABEL',
        'اسم النسخة الجديد 2–50 حرفاً',
        'New copy label must be 2-50 characters',
      );
    }
    const label = dto.label.trim();
    const now = new Date(this.clock());
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:addresses:${actor.userId}`}))`;
      const source = await tx.customerAddress.findFirst({
        where: { id, customerId: actor.userId },
      });
      if (!source) {
        throw notFound('ADDRESS_NOT_FOUND',
          'العنوان غير موجود', 'Address not found');
      }
      const mine = await tx.customerAddress.findMany({
        where: { customerId: actor.userId },
        select: { label: true },
      });
      if (mine.length >= MAX_ADDRESSES_PER_CUSTOMER) {
        throw conflict(
          'ADDRESS_LIMIT_REACHED',
          `الحد الأقصى ${MAX_ADDRESSES_PER_CUSTOMER} عناوين محفوظة`,
          `Maximum ${MAX_ADDRESSES_PER_CUSTOMER} saved addresses`,
        );
      }
      if (mine.some((a) => (a.label ?? '').trim().toLowerCase()
        === label.toLowerCase())) {
        throw conflict(
          'ADDRESS_LABEL_TAKEN',
          'لديك عنوان بهذا الاسم؛ اختر اسماً مختلفاً للنسخة',
          'You already have an address with this label',
        );
      }
      const row = await tx.customerAddress.create({
        data: {
          id: randomUUID(), customerId: actor.userId, label,
          recipientName: source.recipientName, phone: source.phone,
          governorateCode: source.governorateCode,
          districtCode: source.districtCode,
          deliveryZoneId: source.deliveryZoneId,
          neighborhood: source.neighborhood,
          neighborhoodId: source.neighborhoodId,
          street: source.street, landmark: source.landmark,
          notes: source.notes, isDefault: false,
          createdAt: now, updatedAt: now,
        },
      });
      await tx.customerAddressAuditLog.create({
        data: {
          id: randomUUID(), customerId: actor.userId,
          action: 'address_duplicated',
          deletedCount: 0, hadDefault: source.isDefault, at: now,
        },
      });
      const address: CustomerAddress = {
        id: row.id, customerId: row.customerId,
        ...(row.label ? { label: row.label } : {}),
        recipientName: row.recipientName, phone: row.phone,
        governorateCode: row.governorateCode,
        districtCode: row.districtCode,
        ...(row.deliveryZoneId
          ? { deliveryZoneId: row.deliveryZoneId } : {}),
        ...(row.neighborhood ? { neighborhood: row.neighborhood } : {}),
        ...(row.neighborhoodId
          ? { neighborhoodId: row.neighborhoodId } : {}),
        street: row.street,
        ...(row.landmark ? { landmark: row.landmark } : {}),
        ...(row.notes ? { notes: row.notes } : {}),
        isDefault: row.isDefault,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
      return { address, sourceId: source.id, alreadyApplied: false };
    });
  }

  // ---------- المعاينة والكوبون والإتمام ----------

  async preview(actor: AuthPrincipal, input: unknown): Promise<CartSummary> {
    const dto = assertObject(input ?? {}, 'INVALID_CHECKOUT', 'بيانات المعاينة غير صالحة', 'Invalid preview data');
    rejectUnknownFields(dto, ['addressId', 'couponCode', 'loyaltyPointsToRedeem', 'walletAmountYer', 'deliveryWindow']);
    const addressId = optionalString(dto.addressId, 100, 'INVALID_ADDRESS', 'العنوان غير صالح', 'Invalid address');
    const couponCode = optionalString(dto.couponCode, 40, 'INVALID_COUPON', 'الكوبون غير صالح', 'Invalid coupon');
    const deliveryWindow = parseDeliveryWindow(dto.deliveryWindow);
    const loyaltyPointsToRedeem = this.loyaltyPointsOf(dto);
    const walletAmountYer = this.walletAmountOf(dto);
    const address = await this.resolveAddress(actor, addressId);
    return this.buildSummary(
      actor, address, couponCode, 'preview', loyaltyPointsToRedeem,
      walletAmountYer, deliveryWindow,
    );
  }

  async firstOrderCouponStatus(actor: AuthPrincipal): Promise<FirstOrderCouponStatus> {
    // القاعدة من صف coupons في القاعدة فقط (DB-7)؛ غياب الصف يعني
    // كوبوناً غير متاح صراحة، لا قيماً من الكود ولا خصماً صامتاً.
    const rule = await this.repository.getCouponRule(FIRST_ORDER_COUPON_CODE);
    const used = (await this.repository.couponUsageCounts(
      FIRST_ORDER_COUPON_CODE, actor.userId,
    )).customer > 0;
    const previous = await this.orders.countActiveOrdersForCustomer(actor.userId);
    const now = this.clock();
    const inWindow =
      !!rule &&
      now >= Date.parse(rule.validFrom) &&
      now <= Date.parse(rule.validUntil);
    const eligible =
      !!rule && rule.isActive !== false && inWindow && !used && previous === 0;
    return {
      code: FIRST_ORDER_COUPON_CODE,
      percentOff: rule?.percentOff ?? 0,
      maxDiscountYer: rule?.maxDiscountYer ?? 0,
      minSubtotalYer: rule?.minSubtotalYer ?? 0,
      validUntil: rule?.validUntil ?? new Date(0).toISOString(),
      eligible,
      alreadyUsed: used,
      hasPreviousOrders: previous > 0,
      messageAr: eligible
        ? `كوبون أول طلب ${rule!.code}: خصم ${rule!.percentOff}% حتى ${rule!.maxDiscountYer} ريال عند مجموع ${rule!.minSubtotalYer} ريال فأكثر`
        : used
          ? 'استخدمت كوبون أول طلب من قبل'
          : previous > 0
            ? 'كوبون أول طلب لمن لم يطلب من قبل فقط'
            : 'كوبون أول طلب غير متاح حالياً',
      messageEn: eligible
        ? `First-order coupon ${rule!.code}: ${rule!.percentOff}% off up to ${rule!.maxDiscountYer} YER on subtotals of ${rule!.minSubtotalYer} YER or more`
        : used
          ? 'You already used the first-order coupon'
          : previous > 0
            ? 'The first-order coupon is for customers with no previous orders'
            : 'The first-order coupon is not currently available',
    };
  }

  async listCouponAudit() {
    return this.repository.listCouponAudit();
  }

  async checkout(
    actor: AuthPrincipal,
    input: unknown,
    idempotencyKey?: string,
  ): Promise<{ order: Order; idempotentReplay: boolean }> {
    const dto = assertObject(input, 'INVALID_CHECKOUT', 'بيانات إتمام الطلب غير صالحة', 'Invalid checkout data');
    rejectUnknownFields(dto, ['addressId', 'couponCode', 'notes', 'paymentMethod', 'transferAccountId', 'loyaltyPointsToRedeem', 'walletAmountYer', 'deliveryWindow']);
    const addressId = requiredString(dto.addressId, 1, 100, 'INVALID_ADDRESS', 'اختر عنوان توصيل', 'Choose a delivery address');
    const couponCode = optionalString(dto.couponCode, 40, 'INVALID_COUPON', 'الكوبون غير صالح', 'Invalid coupon');
    const notes = optionalString(dto.notes, 500, 'INVALID_NOTES', 'الملاحظات غير صالحة', 'Invalid notes');
    const paymentMethod =
      dto.paymentMethod === undefined ? 'cod' : dto.paymentMethod;
    if (paymentMethod !== 'cod' && paymentMethod !== 'manual_transfer') {
      throw badRequest(
        'UNSUPPORTED_PAYMENT_METHOD',
        'طريقة الدفع غير مدعومة؛ المتاح الدفع عند الاستلام أو التحويل اليدوي بإيصال',
        'Unsupported payment method; use cash on delivery or manual transfer with receipt',
      );
    }
    const deliveryWindow = parseDeliveryWindow(dto.deliveryWindow);
    const loyaltyPointsToRedeem = this.loyaltyPointsOf(dto);
    const walletAmountYer = this.walletAmountOf(dto);
    const transferAccountId = optionalString(
      dto.transferAccountId, 100, 'INVALID_TRANSFER_ACCOUNT',
      'حساب التحويل غير صالح', 'Invalid transfer account',
    );
    if (paymentMethod === 'cod' && transferAccountId) {
      throw badRequest(
        'INVALID_TRANSFER_ACCOUNT',
        'حساب التحويل لا ينطبق على الدفع عند الاستلام',
        'Transfer account does not apply to cash on delivery',
      );
    }
    let key: string | undefined;
    if (idempotencyKey !== undefined && idempotencyKey !== '') {
      if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
        throw badRequest(
          'INVALID_IDEMPOTENCY_KEY',
          'مفتاح عدم التكرار غير صالح (8–128 حرفاً إنجليزياً/رقماً/شرطة)',
          'Invalid Idempotency-Key (8-128 letters/digits/dashes)',
        );
      }
      key = idempotencyKey;
    }

    // إتمام بمعاملة قاعدة واحدة — التحقق وحجز المخزون والكوبون
    // والطلب وعناصره وتفريغ السلة وإكمال عدم التكرار، وفشل أي جزء
    // يرجع بالكل. لا مطالبات منفصلة ولا قفل عملية ولا تعويض.
    return this.checkoutTransactional(actor, {
      addressId,
      couponCode,
      notes,
      paymentMethod,
      transferAccountId,
      loyaltyPointsToRedeem,
      walletAmountYer,
      deliveryWindow,
      key,
    });
  }

  /**
   * إتمام بمعاملة قاعدة واحدة عبر مستودع الطلبات. صف processing
   * انتقالي قديم يُنتظر حتى 30 ثانية ثم 409؛ رفض الكوبون يُدقَّق
   * بعد رجوع المعاملة حتى لا يضيع التدقيق معها؛ تعارض قيد فريد
   * نادر يعيد المحاولة فيرى الحالة الفعلية ويرد بدلالتها.
   */
  private async checkoutTransactional(
    actor: AuthPrincipal,
    input: {
      addressId: string;
      couponCode?: string;
      notes?: string;
      paymentMethod: 'cod' | 'manual_transfer';
      transferAccountId?: string;
      loyaltyPointsToRedeem?: number;
      walletAmountYer?: number;
      deliveryWindow?: { date: string; code: string };
      key?: string;
    },
  ): Promise<{ order: Order; idempotentReplay: boolean }> {
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          addressId: input.addressId,
          couponCode: input.couponCode?.toUpperCase(),
          notes: input.notes,
          paymentMethod: input.paymentMethod,
          transferAccountId: input.transferAccountId,
          loyaltyPointsToRedeem: input.loyaltyPointsToRedeem ?? 0,
          walletAmountYer: input.walletAmountYer ?? 0,
          deliveryWindow: input.deliveryWindow ?? null,
        }),
      )
      .digest('hex');
    const deadlineMs = Date.now() + 30_000;
    for (let attempt = 0; ; attempt += 1) {
      let result;
      try {
        result = await this.ordersRepository.checkoutAtomically({
          actor: { userId: actor.userId, role: actor.role },
          addressId: input.addressId,
          couponCode: input.couponCode,
          notes: input.notes,
          paymentMethod: input.paymentMethod,
          transferAccountId: input.transferAccountId,
          loyaltyPointsToRedeem: input.loyaltyPointsToRedeem,
          walletAmountYer: input.walletAmountYer,
          deliveryWindow: input.deliveryWindow,
          idempotency: input.key
            ? { key: input.key, fingerprint }
            : undefined,
          operationId: randomUUID(),
          nowMs: this.clock(),
          idempotencyCompletedTtlMs: IDEMPOTENCY_COMPLETED_TTL_MS,
        });
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === 'P2002' && attempt < 3) continue;
        throw error;
      }
      if (result.kind === 'created') {
        await this.orders.notifyOrderCreated(result.order);
        return { order: result.order, idempotentReplay: false };
      }
      if (result.kind === 'replay') {
        return { order: result.order, idempotentReplay: true };
      }
      if (result.kind === 'idempotency_in_progress') {
        if (Date.now() >= deadlineMs) throwOrderPlacementFailure(result);
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      if (result.kind === 'coupon_rejected') {
        await this.repository.appendCouponAudit({
          id: randomUUID(),
          action: 'coupon_rejected',
          customerId: actor.userId,
          code: result.code,
          reasonCode: result.reasonCode,
          source: 'checkout',
          at: new Date(this.clock()).toISOString(),
        });
      }
      throwOrderPlacementFailure(result);
    }
  }

  // ---------- داخلي ----------

  private async loadCart(customerId: string): Promise<Cart> {
    return (
      (await this.repository.getCart(customerId)) ?? {
        customerId,
        items: [],
        updatedAt: new Date(this.clock()).toISOString(),
      }
    );
  }

  private assertQuantity(quantity: unknown): asserts quantity is number {
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QTY_PER_LINE
    ) {
      throw badRequest(
        'INVALID_QUANTITY',
        `الكمية يجب أن تكون عدداً صحيحاً بين 1 و${MAX_QTY_PER_LINE}`,
        `Quantity must be an integer between 1 and ${MAX_QTY_PER_LINE}`,
      );
    }
  }

  private async resolveAddress(
    actor: AuthPrincipal,
    addressId?: string,
  ): Promise<CustomerAddress | undefined> {
    if (addressId) return this.getAddress(actor, addressId);
    const addresses = await this.repository.listAddresses(actor.userId);
    return addresses.find((a) => a.isDefault) ?? addresses[0];
  }

  private async validateAddressInput(
    input: unknown,
    requireAll: boolean,
    existing?: CustomerAddress,
  ): Promise<Partial<CustomerAddress> & { isDefault?: boolean }> {
    const dto = assertObject(input, 'INVALID_ADDRESS', 'بيانات العنوان غير صالحة', 'Invalid address data');
    rejectUnknownFields(dto, [
      'label',
      'recipientName',
      'phone',
      'governorateCode',
      'districtCode',
      'deliveryZoneId',
      'neighborhood',
      'neighborhoodId',
      'street',
      'landmark',
      'notes',
      'isDefault',
    ]);
    const fields: Partial<CustomerAddress> = {};
    const has = (key: string) => dto[key] !== undefined;

    if (requireAll || has('recipientName')) {
      fields.recipientName = requiredString(dto.recipientName, 2, 100, 'INVALID_RECIPIENT_NAME', 'اسم المستلم غير صالح', 'Invalid recipient name');
    }
    if (requireAll || has('phone')) {
      const phone = normalizeYemeniPhone(dto.phone);
      if (!phone) {
        throw badRequest('INVALID_PHONE', 'رقم الهاتف اليمني غير صالح', 'Invalid Yemeni phone number');
      }
      fields.phone = phone;
    }
    if (requireAll || has('governorateCode') || has('districtCode')) {
      // المحافظة والمديرية يُتحقق منهما معاً دائماً حتى لا ينفصلا.
      const governorateCode = dto.governorateCode;
      const governorate = typeof governorateCode === 'string'
        ? await this.prisma.governorate.findUnique({ where: { code: governorateCode } })
        : null;
      if (!governorate || !governorate.isActive) {
        throw badRequest('INVALID_GOVERNORATE', 'المحافظة غير موجودة أو معطلة', 'Governorate not found or inactive');
      }
      const districtCode = dto.districtCode;
      const district = typeof districtCode === 'string'
        ? await this.prisma.district.findUnique({
            where: { governorateCode_code: { governorateCode: governorateCode as string, code: districtCode } },
          })
        : null;
      if (!district || !district.isActive) {
        throw badRequest(
          'INVALID_DISTRICT',
          'المديرية غير موجودة أو لا تتبع المحافظة المختارة (المديريات الحالية عيّنة صنعاء/عدن/تعز)',
          'District not found or does not belong to the selected governorate (current districts are a Sanaa/Aden/Taiz sample)',
        );
      }
      fields.governorateCode = governorateCode as string;
      fields.districtCode = districtCode as string;
    }
    if (requireAll || has('street')) {
      fields.street = requiredString(dto.street, 3, 300, 'INVALID_STREET', 'الشارع/العنوان التفصيلي غير صالح', 'Invalid street address');
    }
    if (has('deliveryZoneId')) {
      if (dto.deliveryZoneId === null || dto.deliveryZoneId === '') {
        fields.deliveryZoneId = undefined;
      } else if (typeof dto.deliveryZoneId !== 'string'
        || dto.deliveryZoneId.trim().length > 128) {
        throw badRequest('INVALID_DELIVERY_ZONE', 'منطقة التوصيل غير صالحة', 'Invalid delivery zone');
      } else {
        const zone = await this.prisma.deliveryZone.findUnique({
          where: { id: dto.deliveryZoneId.trim() },
        });
        const gov = fields.governorateCode ?? existing?.governorateCode;
        if (!zone || !zone.isActive || (gov && zone.governorateCode !== gov)) {
          throw badRequest('INVALID_DELIVERY_ZONE',
            'منطقة التوصيل غير موجودة أو معطلة أو لا تتبع محافظة العنوان',
            'Delivery zone not found, inactive, or outside the address governorate');
        }
        fields.deliveryZoneId = zone.id;
      }
    }
    if (has('label')) fields.label = optionalString(dto.label, 50, 'INVALID_ADDRESS_LABEL', 'اسم العنوان غير صالح', 'Invalid address label');
    if (has('neighborhood')) fields.neighborhood = optionalString(dto.neighborhood, 100, 'INVALID_NEIGHBORHOOD', 'الحي غير صالح', 'Invalid neighborhood');
    if (has('neighborhoodId')) {
      if (dto.neighborhoodId === null || dto.neighborhoodId === '') {
        fields.neighborhoodId = undefined;
      } else if (typeof dto.neighborhoodId !== 'string'
        || dto.neighborhoodId.trim().length > 128) {
        throw badRequest('INVALID_NEIGHBORHOOD', 'الحي المرجعي غير صالح', 'Invalid neighborhood');
      } else {
        const nbh = await this.prisma.neighborhood.findUnique({
          where: { id: dto.neighborhoodId.trim() },
        });
        const gov = fields.governorateCode ?? existing?.governorateCode;
        const dist = fields.districtCode ?? existing?.districtCode;
        if (!nbh || !nbh.isActive || nbh.governorateCode !== gov
          || nbh.districtCode !== dist) {
          throw badRequest('INVALID_NEIGHBORHOOD',
            'الحي غير موجود أو معطل أو لا يتبع المديرية المختارة',
            'Neighborhood not found, inactive, or outside the selected district');
        }
        fields.neighborhoodId = nbh.id;
        // النص الحر يزامن اسم الحي المرجعي إن لم يُرسل صراحة.
        if (!has('neighborhood')) fields.neighborhood = nbh.nameAr;
      }
    } else if ((fields.governorateCode || fields.districtCode)
      && existing?.neighborhoodId) {
      // تغيير المحافظة/المديرية بلا حي جديد يفك ربط الحي القديم.
      fields.neighborhoodId = undefined;
    }
    if (has('landmark')) fields.landmark = optionalString(dto.landmark, 200, 'INVALID_LANDMARK', 'العلامة القريبة غير صالحة', 'Invalid landmark');
    if (has('notes')) fields.notes = optionalString(dto.notes, 500, 'INVALID_NOTES', 'الملاحظات غير صالحة', 'Invalid notes');
    if (has('isDefault')) {
      if (typeof dto.isDefault !== 'boolean') {
        throw badRequest('INVALID_ADDRESS', 'قيمة العنوان الافتراضي غير صالحة', 'Invalid default flag');
      }
      fields.isDefault = dto.isDefault;
    }
    return fields;
  }

  private async evaluateCoupon(
    actor: AuthPrincipal,
    rawCode: string,
    lines: { productId: string; categoryId: string; sellerId: string; lineTotalYer: number }[],
    source: 'preview' | 'checkout',
  ): Promise<CouponEvaluation> {
    const code = rawCode.trim().toUpperCase();
    const reject = async (reasonCode: string, extra: {
      minSubtotalYer?: number; eligibleSubtotalYer?: number;
    } = {}): Promise<never> => {
      await this.repository.appendCouponAudit({
        id: randomUUID(),
        action: 'coupon_rejected',
        customerId: actor.userId,
        code: code || rawCode,
        reasonCode,
        source,
        at: new Date(this.clock()).toISOString(),
      });
      const message = couponRejectMessage(reasonCode, extra);
      throw bilingualError(
        message.status as HttpStatus, message.code,
        message.messageAr, message.messageEn,
      );
    };
    if (!COUPON_CODE_PATTERN.test(code)) {
      return reject('COUPON_NOT_FOUND');
    }
    const rule: CouponRule | undefined = await this.repository.getCouponRule(code);
    const counts = rule
      ? await this.repository.couponUsageCounts(code, actor.userId)
      : { total: 0, customer: 0 };
    const previous = rule?.firstOrderOnly
      ? await this.orders.countActiveOrdersForCustomer(actor.userId)
      : 0;
    const result = evaluateCoupon(
      rule
        ? {
            ...rule,
            titleAr: rule.titleAr ?? null,
            titleEn: rule.titleEn ?? null,
            isActive: rule.isActive ?? true,
            validFrom: new Date(rule.validFrom),
            validUntil: new Date(rule.validUntil),
            version: 0,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          }
        : null,
      lines,
      {
        customerId: actor.userId,
        nowMs: this.clock(),
        customerRedeemedCount: counts.customer,
        totalRedeemedCount: counts.total,
        previousActiveOrders: previous,
      },
    );
    if (!result.ok) {
      return reject(result.reasonCode, {
        minSubtotalYer: result.minSubtotalYer,
        eligibleSubtotalYer: result.eligibleSubtotalYer,
      });
    }
    return {
      code: rule!.code,
      titleAr: rule!.titleAr,
      titleEn: rule!.titleEn,
      discountType: rule!.discountType,
      percentOff: rule!.percentOff,
      fixedDiscountYer: rule!.fixedDiscountYer,
      maxDiscountYer: rule!.maxDiscountYer,
      minSubtotalYer: rule!.minSubtotalYer,
      eligibleSubtotalYer: result.eligibleSubtotalYer,
      discountYer: result.discountYer,
      freeDelivery: rule!.freeDelivery,
      discountBearer: rule!.discountBearer,
      isDemo: rule!.isDemo,
    };
  }

  private loyaltyPointsOf(dto: Record<string, unknown>): number | undefined {
    const value = dto.loyaltyPointsToRedeem;
    if (value === undefined || value === null || value === 0) return undefined;
    if (!Number.isInteger(value) || (value as number) < 0
      || (value as number) > 1_000_000_000) {
      throw badRequest(
        'LOYALTY_POINTS_INVALID',
        'عدد نقاط الولاء المطلوب استبدالها غير صالح',
        'Requested loyalty points to redeem are invalid',
      );
    }
    return value as number;
  }

  private walletAmountOf(dto: Record<string, unknown>): number | undefined {
    const value = dto.walletAmountYer;
    if (value === undefined || value === null || value === 0) return undefined;
    if (!Number.isInteger(value) || (value as number) < 0
      || (value as number) > 1_000_000_000) {
      throw badRequest(
        'WALLET_AMOUNT_INVALID',
        'مبلغ الدفع من المحفظة غير صالح',
        'Requested wallet amount is invalid',
      );
    }
    return value as number;
  }

  private async buildSummary(
    actor: AuthPrincipal,
    address: CustomerAddress | undefined,
    couponCode?: string,
    auditSource?: 'preview' | 'checkout',
    loyaltyPointsToRedeem?: number,
    walletAmountYer?: number,
    deliveryWindow?: DeliveryWindow,
  ): Promise<CartSummary> {
    const cart = await this.loadCart(actor.userId);
    const items: CartLineView[] = [];
    const categoryByLine = new Map<string, string>();
    for (const line of cart.items) {
      const warnings: BilingualWarning[] = [];
      try {
        const lookup = await this.catalog.getVariant(line.productId, line.variantId);
        const currentUnitPriceYer = lookup.unitPriceYer;
        const priceChanged = currentUnitPriceYer !== line.unitPriceAtAddYer;
        if (priceChanged) {
          warnings.push({
            code: 'PRICE_CHANGED',
            messageAr: `تغيّر السعر من ${line.unitPriceAtAddYer} إلى ${currentUnitPriceYer} ريال`,
            messageEn: `Price changed from ${line.unitPriceAtAddYer} to ${currentUnitPriceYer} YER`,
          });
        }
        let status: CartLineView['status'] = 'available';
        if (lookup.variant.stock <= 0) {
          status = 'out_of_stock';
          warnings.push({
            code: 'OUT_OF_STOCK',
            messageAr: 'نفد هذا المنتج منذ إضافته',
            messageEn: 'This product went out of stock since you added it',
          });
        } else if (line.quantity > lookup.variant.stock) {
          status = 'insufficient_stock';
          warnings.push({
            code: 'INSUFFICIENT_STOCK',
            messageAr: `المتاح الآن ${lookup.variant.stock} فقط`,
            messageEn: `Only ${lookup.variant.stock} available now`,
          });
        }
        categoryByLine.set(
          `${line.productId}::${line.variantId}`, lookup.product.categoryId);
        const sellerClosure = lookup.product.sellerClosure
          ?? lookup.product.seller?.closure ?? null;
        if (sellerClosure?.state === 'active') {
          warnings.push({
            code: 'SELLER_TEMPORARILY_CLOSED',
            messageAr: `متجر ${lookup.product.seller?.nameAr ?? ''} مغلق مؤقتاً حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن؛ لا يمكن إتمام طلب يشمله الآن`,
            messageEn: `Store ${lookup.product.seller?.nameEn ?? ''} is temporarily closed until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time; checkout including it is unavailable now`,
          });
        } else if (sellerClosure?.state === 'scheduled') {
          warnings.push({
            code: 'SELLER_CLOSURE_SCHEDULED',
            messageAr: `متجر ${lookup.product.seller?.nameAr ?? ''} سيغلق مؤقتاً من ${formatClosureMoment(sellerClosure.startsAt, 'ar')} حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن`,
            messageEn: `Store ${lookup.product.seller?.nameEn ?? ''} will close temporarily from ${formatClosureMoment(sellerClosure.startsAt, 'en')} until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time`,
          });
        }
        items.push({
          productId: line.productId,
          variantId: line.variantId,
          sellerId: lookup.product.sellerId,
          sellerNameAr: lookup.product.seller?.nameAr,
          sellerNameEn: lookup.product.seller?.nameEn,
          sellerClosure,
          productNameAr: lookup.product.nameAr,
          productNameEn: lookup.product.nameEn,
          variantNameAr: lookup.variant.nameAr,
          variantNameEn: lookup.variant.nameEn,
          quantity: line.quantity,
          unitPriceAtAddYer: line.unitPriceAtAddYer,
          currentUnitPriceYer,
          priceChanged,
          availableStock: lookup.variant.stock,
          status,
          lineTotalYer: status === 'available' ? currentUnitPriceYer * line.quantity : 0,
          warnings,
        });
      } catch {
        warnings.push({
          code: 'PRODUCT_UNAVAILABLE',
          messageAr: 'هذا المنتج لم يعد متاحاً (أُخفي أو أُوقف)',
          messageEn: 'This product is no longer available (hidden or suspended)',
        });
        items.push({
          productId: line.productId,
          variantId: line.variantId,
          sellerId: line.sellerId,
          productNameAr: line.productNameAr,
          productNameEn: line.productNameEn,
          variantNameAr: line.variantNameAr,
          variantNameEn: line.variantNameEn,
          quantity: line.quantity,
          unitPriceAtAddYer: line.unitPriceAtAddYer,
          currentUnitPriceYer: null,
          priceChanged: false,
          availableStock: null,
          status: 'unavailable',
          lineTotalYer: 0,
          warnings,
        });
      }
    }

    const subtotalYer = items.reduce((sum, i) => sum + i.lineTotalYer, 0);
    const availableLines = items.filter((i) => i.status === 'available');
    let coupon: CouponEvaluation | undefined;
    if (couponCode) {
      coupon = await this.evaluateCoupon(
        actor,
        couponCode,
        availableLines.map((i) => ({
          productId: i.productId,
          categoryId: categoryByLine.get(`${i.productId}::${i.variantId}`) ?? '',
          sellerId: i.sellerId ?? '',
          lineTotalYer: i.lineTotalYer,
        })),
        auditSource ?? 'preview',
      );
    }
    const discountYer = coupon?.discountYer ?? 0;
    // معاينة ولاء بلا استهلاك (الدفعة 39): رصيد مشتق وأقصى نقاط
    // بقواعد معلنة؛ طلب استبدال غير صالح يرفض معلناً كما الكوبون.
    const loyalty = await this.prisma.$transaction(async (tx) => {
      const rules = await ensureLoyaltyRules(tx);
      const balances = await loyaltyBalances(tx, actor.userId);
      const isDemo = loyaltyScopeIsDemo(rules.scope);
      const balance = isDemo ? balances.demo : balances.real;
      const applies = rules.isEnabled
        && scopeAppliesToCustomer(rules.scope, actor.isDemo);
      const itemsAfterCouponYer = subtotalYer - discountYer;
      const maxPoints = applies
        ? maxRedeemPoints(rules, itemsAfterCouponYer, balance)
        : 0;
      let requestedDiscountYer = 0;
      if (loyaltyPointsToRedeem) {
        try {
          requestedDiscountYer = evaluateRedeem({
            rules,
            customerIsDemo: actor.isDemo,
            requestedPoints: loyaltyPointsToRedeem,
            itemsAfterCouponYer,
            balance,
          }).discountYer;
        } catch (error) {
          if (error instanceof LoyaltyReject) {
            throw bilingualError(
              error.status as HttpStatus, error.code,
              error.messageAr, error.messageEn,
            );
          }
          throw error;
        }
      }
      return {
        isEnabled: rules.isEnabled,
        scope: rules.scope,
        isDemo,
        appliesToYou: applies,
        balancePoints: balance,
        balanceDemoPoints: balances.demo,
        balanceRealPoints: balances.real,
        maxPoints,
        maxDiscountYer: maxPoints * rules.redeemYerPerPoint,
        requestedPoints: loyaltyPointsToRedeem ?? 0,
        discountYer: requestedDiscountYer,
        minRedeemPoints: rules.minRedeemPoints,
        redeemStepPoints: rules.redeemStepPoints,
        redeemYerPerPoint: rules.redeemYerPerPoint,
        maxRedeemPercent: rules.maxRedeemPercent,
        disclaimerAr: !rules.isEnabled
          ? 'برنامج النقاط معطّل حالياً: لا كسب ولا استبدال، والنقاط ليست مالاً حقيقياً'
          : isDemo
            ? 'نقاط تجريبية موسومة لحسابات تجريبية فقط، ليست مالاً حقيقياً'
            : 'نقاط ولاء حقيقية: خصم عند الإتمام فقط ولا تُصرف نقداً',
        disclaimerEn: !rules.isEnabled
          ? 'Points program disabled: no earning or redeeming; points are not real money'
          : isDemo
            ? 'Labeled demo points for demo accounts only, not real money'
            : 'Real loyalty points: checkout discount only, never cash',
      };
    });
    const loyaltyDiscountYer = loyalty.discountYer;
    // رسم التوصيل من جدول إدارة PostgreSQL (الدفعة 15) بنفس حلّ
    // معاملة الإتمام؛ غياب قاعدة مطابقة حاجب صريح لا رقم صامت.
    const fee = address && items.length > 0
      ? await resolveDeliveryFee(this.prisma, {
          governorateCode: address.governorateCode,
          districtCode: address.districtCode,
          explicitZoneId: address.deliveryZoneId ?? null,
          neighborhoodId: address.neighborhoodId ?? null,
          sellerIds: [...new Set(availableLines
            .map((i) => i.sellerId).filter(Boolean) as string[])],
          categoryIds: [...new Set(availableLines
            .map((i) => categoryByLine.get(`${i.productId}::${i.variantId}`))
            .filter(Boolean) as string[])],
          subtotalAfterDiscountYer: subtotalYer - discountYer,
          now: new Date(this.clock()),
        })
      : null;
    // ترتيب موثق: خصم العناصر، ثم حد التوصيل المجاني على
    // (المجموع − الخصم) داخل حلّ الرسم، ثم كوبون التوصيل
    // المجاني يعفي الرسم المحصّل المتبقي فقط.
    const couponDeliveryDiscountYer = coupon?.freeDelivery && fee
      ? fee.chargedFeeYer
      : 0;
    const deliveryFeeEstimateYer = !address
      ? null
      : items.length === 0
        ? 0
        : fee
          ? fee.chargedFeeYer - couponDeliveryDiscountYer
          : null;

    const checkoutBlockers: BilingualWarning[] = [];
    if (items.length === 0) {
      checkoutBlockers.push({
        code: 'EMPTY_CART',
        messageAr: 'سلتك فارغة',
        messageEn: 'Your cart is empty',
      });
    }
    if (items.some((i) => i.status !== 'available')) {
      checkoutBlockers.push({
        code: 'CART_HAS_UNAVAILABLE_ITEMS',
        messageAr: 'في سلتك عناصر نافدة أو غير متاحة — عدّلها أو احذفها',
        messageEn: 'Your cart has out-of-stock or unavailable items — adjust or remove them',
      });
    }
    if (!address) {
      checkoutBlockers.push({
        code: 'NO_DELIVERY_ADDRESS',
        messageAr: 'أضف عنوان توصيل أولاً',
        messageEn: 'Add a delivery address first',
      });
    }
    // الدفعة 55: إغلاق نشط حاجب إتمام في المعاينة أيضاً؛ الفرض
    // الذري النهائي داخل معاملة إنشاء الطلب بقفل صف البائع.
    const closedSellers = [...new Map(items
      .filter((i) => i.sellerClosure?.state === 'active' && i.sellerId)
      .map((i) => [i.sellerId as string, {
        sellerId: i.sellerId as string,
        sellerNameAr: i.sellerNameAr,
        sellerNameEn: i.sellerNameEn,
        closure: i.sellerClosure as NonNullable<typeof i.sellerClosure>,
      }])).values()];
    for (const closed of closedSellers) {
      checkoutBlockers.push({
        code: 'SELLER_TEMPORARILY_CLOSED',
        messageAr: `المتجر مغلق مؤقتاً (${closed.sellerNameAr ?? ''}) حتى ${formatClosureMoment(closed.closure.endsAt, 'ar')} بتوقيت عدن؛ احذف عناصره أو حاول بعد عودته${closed.closure.messageAr ? ` — رسالة المتجر: ${closed.closure.messageAr}` : ''}`,
        messageEn: `Store temporarily closed (${closed.sellerNameEn ?? ''}) until ${formatClosureMoment(closed.closure.endsAt, 'en')} Aden time; remove its items or retry after it reopens${closed.closure.messageEn ? ` — store message: ${closed.closure.messageEn}` : ''}`,
      });
    }
    if (address && items.length > 0 && !fee) {
      checkoutBlockers.push({
        code: 'DELIVERY_FEE_RULE_MISSING',
        messageAr: 'لا توجد قاعدة رسم توصيل نشطة لمنطقتك حالياً؛ لا يمكن إتمام الطلب حتى تضيفها الإدارة',
        messageEn: 'No active delivery fee rule covers your area; checkout is unavailable until admin adds one',
      });
    }

    // معاينة محفظة بلا حجز (الدفعة 46): رصيد مشتق مفصول وحد
    // إنفاق معلن؛ مبلغ مطلوب غير صالح يرفض معلناً كما الإتمام.
    const totalEstimateYer = subtotalYer - discountYer - loyaltyDiscountYer
      + (deliveryFeeEstimateYer ?? 0);
    const wallet = await this.prisma.$transaction(async (tx) => {
      const rules = await ensureWalletRules(tx);
      const balances = await walletBalances(tx, actor.userId);
      const isDemo = walletScopeIsDemo(rules.scope);
      const availableYer = isDemo
        ? balances.demo.availableYer : balances.real.availableYer;
      const applies = rules.isEnabled
        && walletScopeApplies(rules.scope, actor.isDemo);
      if (walletAmountYer) {
        try {
          evaluateWalletSpend({
            rules, customerIsDemo: actor.isDemo,
            requestedYer: walletAmountYer,
            totalYer: totalEstimateYer, availableYer,
          });
        } catch (error) {
          if (error instanceof WalletReject) {
            throw bilingualError(
              error.status as HttpStatus, error.code,
              error.messageAr, error.messageEn,
            );
          }
          throw error;
        }
      }
      return {
        isEnabled: rules.isEnabled,
        scope: rules.scope,
        isDemo,
        appliesToYou: applies,
        availableYer,
        availableDemoYer: balances.demo.availableYer,
        availableRealYer: balances.real.availableYer,
        heldDemoYer: balances.demo.heldYer,
        heldRealYer: balances.real.heldYer,
        maxSpendPerOrderYer: rules.maxSpendPerOrderYer,
        maxWalletYer: applies
          ? Math.min(availableYer, rules.maxSpendPerOrderYer, totalEstimateYer)
          : 0,
        requestedYer: walletAmountYer ?? 0,
        amountDueEstimateYer: totalEstimateYer - (walletAmountYer ?? 0),
        disclaimerAr: !rules.isEnabled
          ? 'المحفظة النقدية معطّلة حالياً: لا شحن ولا دفع منها، ولا مال حقيقي فيها'
          : isDemo
            ? 'محفظة تجريبية موسومة لحسابات تجريبية فقط، ليست مالاً حقيقياً ولا تُسحب نقداً'
            : 'محفظة حقيقية: دفع جزئي/كامل عند الإتمام، ولا سحب نقدي ولا تحويل بين عملاء',
        disclaimerEn: !rules.isEnabled
          ? 'Cash wallet disabled: no top-up or spending, and it holds no real money'
          : isDemo
            ? 'Labeled demo wallet for demo accounts only, not real money and no cash-out'
            : 'Real wallet: partial/full checkout payment, no cash-out or customer transfers',
      };
    });

    return {
      customerId: actor.userId,
      items,
      itemCount: items.length,
      totalQuantity: items.reduce((sum, i) => sum + i.quantity, 0),
      subtotalYer,
      discountYer,
      couponDeliveryDiscountYer,
      coupon,
      loyaltyDiscountYer,
      loyalty,
      deliveryFeeEstimateYer,
      deliveryFee: fee
        ? {
            ruleId: fee.ruleId,
            scope: fee.scope,
            baseFeeYer: fee.baseFeeYer,
            chargedFeeYer: fee.chargedFeeYer - couponDeliveryDiscountYer,
            freeThresholdYer: fee.freeThresholdYer,
            isFree: fee.isFree,
            isDemo: fee.isDemo,
            zoneId: fee.zone?.id ?? fee.zoneId,
            zoneNameAr: fee.zone?.nameAr ?? null,
            zoneNameEn: fee.zone?.nameEn ?? null,
            explanationAr: couponDeliveryDiscountYer > 0
              ? `${fee.explanationAr} — وأعفى كوبون التوصيل المجاني ${couponDeliveryDiscountYer} ريال`
              : fee.explanationAr,
            explanationEn: couponDeliveryDiscountYer > 0
              ? `${fee.explanationEn} — free-delivery coupon waived ${couponDeliveryDiscountYer} YER`
              : fee.explanationEn,
          }
        : null,
      deliveryAddressId: address?.id,
      // الدفعة 75: المعاينة تعرض النافذة المختارة بتسميتها
      // ونص التفضيل لا الوعد؛ بلا اختيار null صريح.
      deliveryWindow: deliveryWindow
        ? presentDeliveryWindow(deliveryWindow.date, deliveryWindow.code)
          ?? null
        : null,
      totalEstimateYer,
      wallet,
      closedSellers,
      currency: 'YER',
      canCheckout: checkoutBlockers.length === 0,
      checkoutBlockers,
      updatedAt: cart.updatedAt,
    };
  }
}
