import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  AddCartItemInput,
  CartMutationResult,
  CheckoutRepository,
  CreateAddressInput,
  CreateAddressResult,
  SetCartItemQuantityInput,
  UpdateAddressInput,
} from './checkout.repository';
import {
  Cart,
  CouponAuditEntry,
  CouponRedemption,
  CouponRule,
  CustomerAddress,
  MAX_ADDRESSES_PER_CUSTOMER,
  MAX_CART_LINES,
  MAX_CART_TOTAL_QTY,
  MAX_QTY_PER_LINE,
} from './checkout.types';

/**
 * السلة والعناوين والكوبون في PostgreSQL (DB-7: المسار الوحيد).
 * سلة/عناوين: معاملة بقفل استشاري على العميل، فالدمج والحدود
 * 20/50/100 وحد العناوين 10 والافتراضي الواحد تُفرض داخل العملية
 * لا بفحص سابق، والفهرس الجزئي للافتراضي حارس أخير. استهلاك
 * الكوبون ومفتاح عدم التكرار داخل معاملة إتمام الطلب نفسها في
 * PrismaOrdersRepository، وorder_id مفتاح أجنبي حقيقي إلى orders.
 */

type Tx = Prisma.TransactionClient;
type CartItemRow = Prisma.CartItemGetPayload<Record<string, never>>;
type AddressRow = Prisma.CustomerAddressGetPayload<Record<string, never>>;
type RedemptionRow = Prisma.CouponRedemptionGetPayload<Record<string, never>>;
type AuditRow = Prisma.CouponAuditLogGetPayload<Record<string, never>>;

function toCart(customerId: string, updatedAt: Date, items: CartItemRow[]): Cart {
  return {
    customerId,
    updatedAt: updatedAt.toISOString(),
    items: items.map((row) => ({
      productId: row.productId,
      variantId: row.variantId,
      quantity: row.quantity,
      ...(row.productNameAr ? { productNameAr: row.productNameAr } : {}),
      ...(row.productNameEn ? { productNameEn: row.productNameEn } : {}),
      ...(row.variantNameAr ? { variantNameAr: row.variantNameAr } : {}),
      ...(row.variantNameEn ? { variantNameEn: row.variantNameEn } : {}),
      ...(row.sellerId ? { sellerId: row.sellerId } : {}),
      unitPriceAtAddYer: row.unitPriceAtAddYer,
      addedAt: row.addedAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

function toAddress(row: AddressRow): CustomerAddress {
  return {
    id: row.id,
    customerId: row.customerId,
    ...(row.label ? { label: row.label } : {}),
    recipientName: row.recipientName,
    phone: row.phone,
    governorateCode: row.governorateCode,
    districtCode: row.districtCode,
    ...(row.deliveryZoneId ? { deliveryZoneId: row.deliveryZoneId } : {}),
    ...(row.neighborhood ? { neighborhood: row.neighborhood } : {}),
    ...(row.neighborhoodId ? { neighborhoodId: row.neighborhoodId } : {}),
    street: row.street,
    ...(row.landmark ? { landmark: row.landmark } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRedemption(row: RedemptionRow): CouponRedemption {
  return {
    id: row.id,
    customerId: row.customerId,
    code: row.couponCode,
    status: row.status as CouponRedemption['status'],
    operationId: row.operationId,
    ...(row.orderId ? { orderId: row.orderId } : {}),
    ...(row.orderNumber ? { orderNumber: row.orderNumber } : {}),
    discountYer: row.discountYer,
    at: (row.redeemedAt ?? row.claimedAt).toISOString(),
    claimExpiresAt: row.claimExpiresAt.toISOString(),
  };
}

function toAudit(row: AuditRow): CouponAuditEntry {
  return {
    id: row.id,
    action: row.action as CouponAuditEntry['action'],
    customerId: row.customerId,
    code: row.code,
    ...(row.orderId ? { orderId: row.orderId } : {}),
    ...(row.discountYer !== null ? { discountYer: row.discountYer } : {}),
    ...(row.reasonCode ? { reasonCode: row.reasonCode } : {}),
    source: row.source as CouponAuditEntry['source'],
    at: row.at.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class PrismaCheckoutRepository implements CheckoutRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async lockCustomer(tx: Tx, scope: string, customerId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:${scope}:${customerId}`}))`;
  }

  private async readCart(
    client: Tx | PrismaService,
    customerId: string,
  ): Promise<Cart | undefined> {
    const cart = await client.cart.findUnique({
      where: { customerId },
      include: { items: { orderBy: { seq: 'asc' } } },
    });
    return cart ? toCart(cart.customerId, cart.updatedAt, cart.items) : undefined;
  }

  private async ensureCart(tx: Tx, customerId: string, nowMs: number): Promise<void> {
    await tx.cart.upsert({
      where: { customerId },
      create: { customerId, updatedAt: new Date(nowMs) },
      update: {},
    });
  }

  async getCart(customerId: string): Promise<Cart | undefined> {
    return this.readCart(this.prisma, customerId);
  }

  async addCartItem(input: AddCartItemInput): Promise<CartMutationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'cart', input.customerId);
      await this.ensureCart(tx, input.customerId, input.nowMs);
      const items = await tx.cartItem.findMany({
        where: { customerId: input.customerId },
        orderBy: { seq: 'asc' },
      });
      const existing = items.find(
        (i) => i.productId === input.item.productId && i.variantId === input.item.variantId,
      );
      const mergedQuantity = (existing?.quantity ?? 0) + input.quantity;
      if (mergedQuantity > MAX_QTY_PER_LINE) {
        return { ok: false, reason: 'quantity_limit' } as CartMutationResult;
      }
      if (items.length + (existing ? 0 : 1) > MAX_CART_LINES) {
        return { ok: false, reason: 'line_limit' } as CartMutationResult;
      }
      const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
      if (totalQuantity + input.quantity > MAX_CART_TOTAL_QTY) {
        return { ok: false, reason: 'total_limit' } as CartMutationResult;
      }
      if (input.stockLimit <= 0) {
        return {
          ok: false,
          reason: 'out_of_stock',
          stock: input.stockLimit,
        } as CartMutationResult;
      }
      if (mergedQuantity > input.stockLimit) {
        return {
          ok: false,
          reason: 'insufficient_stock',
          stock: input.stockLimit,
        } as CartMutationResult;
      }
      const now = new Date(input.nowMs);
      if (existing) {
        // دمج ذري تحت القفل؛ سعر/أسماء أول إضافة تبقى لقطة التنبيه.
        await tx.cartItem.update({
          where: {
            customerId_productId_variantId: {
              customerId: input.customerId,
              productId: input.item.productId,
              variantId: input.item.variantId,
            },
          },
          data: { quantity: mergedQuantity, updatedAt: now },
        });
      } else {
        await tx.cartItem.create({
          data: {
            customerId: input.customerId,
            productId: input.item.productId,
            variantId: input.item.variantId,
            sellerId: input.item.sellerId ?? null,
            quantity: input.quantity,
            unitPriceAtAddYer: input.item.unitPriceAtAddYer,
            productNameAr: input.item.productNameAr ?? null,
            productNameEn: input.item.productNameEn ?? null,
            variantNameAr: input.item.variantNameAr ?? null,
            variantNameEn: input.item.variantNameEn ?? null,
            addedAt: now,
            updatedAt: now,
          },
        });
      }
      await tx.cart.update({
        where: { customerId: input.customerId },
        data: { updatedAt: now },
      });
      const cart = await this.readCart(tx, input.customerId);
      return { ok: true, cart: cart as Cart } as CartMutationResult;
    });
  }

  async setCartItemQuantity(
    input: SetCartItemQuantityInput,
  ): Promise<CartMutationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'cart', input.customerId);
      await this.ensureCart(tx, input.customerId, input.nowMs);
      const items = await tx.cartItem.findMany({
        where: { customerId: input.customerId },
      });
      const line = items.find(
        (i) => i.productId === input.productId && i.variantId === input.variantId,
      );
      if (!line) return { ok: false, reason: 'not_found' } as CartMutationResult;
      const now = new Date(input.nowMs);
      const where = {
        customerId_productId_variantId: {
          customerId: input.customerId,
          productId: input.productId,
          variantId: input.variantId,
        },
      };
      if (input.quantity === 0) {
        await tx.cartItem.delete({ where });
      } else {
        if (input.quantity > MAX_QTY_PER_LINE) {
          return { ok: false, reason: 'invalid_quantity' } as CartMutationResult;
        }
        const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
        if (totalQuantity + (input.quantity - line.quantity) > MAX_CART_TOTAL_QTY) {
          return { ok: false, reason: 'total_limit' } as CartMutationResult;
        }
        if (
          input.stockLimit !== undefined &&
          input.quantity > line.quantity &&
          input.quantity > input.stockLimit
        ) {
          return {
            ok: false,
            reason: 'insufficient_stock',
            stock: input.stockLimit,
          } as CartMutationResult;
        }
        await tx.cartItem.update({
          where,
          data: { quantity: input.quantity, updatedAt: now },
        });
      }
      await tx.cart.update({
        where: { customerId: input.customerId },
        data: { updatedAt: now },
      });
      const cart = await this.readCart(tx, input.customerId);
      return { ok: true, cart: cart as Cart } as CartMutationResult;
    });
  }

  async removeCartItem(
    customerId: string,
    productId: string,
    variantId: string,
    nowMs: number,
  ): Promise<CartMutationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'cart', customerId);
      await this.ensureCart(tx, customerId, nowMs);
      const deleted = await tx.cartItem.deleteMany({
        where: { customerId, productId, variantId },
      });
      if (deleted.count === 0) {
        return { ok: false, reason: 'not_found' } as CartMutationResult;
      }
      await tx.cart.update({
        where: { customerId },
        data: { updatedAt: new Date(nowMs) },
      });
      const cart = await this.readCart(tx, customerId);
      return { ok: true, cart: cart as Cart } as CartMutationResult;
    });
  }

  async clearCart(customerId: string, nowMs: number): Promise<Cart> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'cart', customerId);
      await this.ensureCart(tx, customerId, nowMs);
      await tx.cartItem.deleteMany({ where: { customerId } });
      const cart = await tx.cart.update({
        where: { customerId },
        data: { updatedAt: new Date(nowMs) },
      });
      return toCart(customerId, cart.updatedAt, []);
    });
  }

  async listAddresses(customerId: string): Promise<CustomerAddress[]> {
    const rows = await this.prisma.customerAddress.findMany({
      where: { customerId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { seq: 'asc' }],
    });
    return rows.map(toAddress);
  }

  async getAddress(
    customerId: string,
    id: string,
  ): Promise<CustomerAddress | undefined> {
    const row = await this.prisma.customerAddress.findFirst({
      where: { id, customerId },
    });
    return row ? toAddress(row) : undefined;
  }

  private async unsetDefaults(
    tx: Tx,
    customerId: string,
    nowMs: number,
  ): Promise<void> {
    await tx.customerAddress.updateMany({
      where: { customerId, isDefault: true },
      data: { isDefault: false, updatedAt: new Date(nowMs) },
    });
  }

  async createAddress(input: CreateAddressInput): Promise<CreateAddressResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'addresses', input.address.customerId);
      const count = await tx.customerAddress.count({
        where: { customerId: input.address.customerId },
      });
      if (count >= MAX_ADDRESSES_PER_CUSTOMER) {
        return { ok: false, reason: 'limit' } as CreateAddressResult;
      }
      const isDefault = input.wantDefault || count === 0;
      if (isDefault) {
        await this.unsetDefaults(tx, input.address.customerId, input.nowMs);
      }
      const now = new Date(input.nowMs);
      const row = await tx.customerAddress.create({
        data: {
          id: input.address.id,
          customerId: input.address.customerId,
          label: input.address.label ?? null,
          recipientName: input.address.recipientName,
          phone: input.address.phone,
          governorateCode: input.address.governorateCode,
          districtCode: input.address.districtCode,
          deliveryZoneId: input.address.deliveryZoneId ?? null,
          neighborhood: input.address.neighborhood ?? null,
          neighborhoodId: input.address.neighborhoodId ?? null,
          street: input.address.street,
          landmark: input.address.landmark ?? null,
          notes: input.address.notes ?? null,
          isDefault,
          createdAt: now,
          updatedAt: now,
        },
      });
      return { ok: true, address: toAddress(row) } as CreateAddressResult;
    });
  }

  async updateAddress(
    input: UpdateAddressInput,
  ): Promise<CustomerAddress | undefined> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'addresses', input.customerId);
      const current = await tx.customerAddress.findFirst({
        where: { id: input.id, customerId: input.customerId },
      });
      if (!current) return undefined;
      if (input.makeDefault && !current.isDefault) {
        await this.unsetDefaults(tx, input.customerId, input.nowMs);
      }
      const fields = input.fields;
      const row = await tx.customerAddress.update({
        where: { id: input.id },
        data: {
          ...('label' in fields ? { label: fields.label ?? null } : {}),
          ...(fields.recipientName !== undefined
            ? { recipientName: fields.recipientName }
            : {}),
          ...(fields.phone !== undefined ? { phone: fields.phone } : {}),
          ...(fields.governorateCode !== undefined
            ? { governorateCode: fields.governorateCode }
            : {}),
          ...(fields.districtCode !== undefined
            ? { districtCode: fields.districtCode }
            : {}),
          ...('deliveryZoneId' in fields
            ? { deliveryZoneId: fields.deliveryZoneId ?? null }
            : {}),
          ...('neighborhood' in fields
            ? { neighborhood: fields.neighborhood ?? null }
            : {}),
          ...('neighborhoodId' in fields
            ? { neighborhoodId: fields.neighborhoodId ?? null }
            : {}),
          ...(fields.street !== undefined ? { street: fields.street } : {}),
          ...('landmark' in fields
            ? { landmark: fields.landmark ?? null }
            : {}),
          ...('notes' in fields ? { notes: fields.notes ?? null } : {}),
          isDefault: input.makeDefault ? true : current.isDefault,
          updatedAt: new Date(input.nowMs),
        },
      });
      return toAddress(row);
    });
  }

  async setDefaultAddress(
    customerId: string,
    id: string,
    nowMs: number,
  ): Promise<CustomerAddress | undefined> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'addresses', customerId);
      const current = await tx.customerAddress.findFirst({
        where: { id, customerId },
      });
      if (!current) return undefined;
      await this.unsetDefaults(tx, customerId, nowMs);
      const row = await tx.customerAddress.update({
        where: { id },
        data: { isDefault: true, updatedAt: new Date(nowMs) },
      });
      return toAddress(row);
    });
  }

  async deleteAddress(
    customerId: string,
    id: string,
    nowMs: number,
  ): Promise<CustomerAddress[] | undefined> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, 'addresses', customerId);
      const current = await tx.customerAddress.findFirst({
        where: { id, customerId },
      });
      if (!current) return undefined;
      await tx.customerAddress.delete({ where: { id } });
      if (current.isDefault) {
        const oldest = await tx.customerAddress.findFirst({
          where: { customerId },
          orderBy: [{ createdAt: 'asc' }, { seq: 'asc' }],
        });
        if (oldest) {
          await tx.customerAddress.update({
            where: { id: oldest.id },
            data: { isDefault: true, updatedAt: new Date(nowMs) },
          });
        }
      }
      const rows = await tx.customerAddress.findMany({
        where: { customerId },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { seq: 'asc' }],
      });
      return rows.map(toAddress);
    });
  }

  async getCouponRule(code: string): Promise<CouponRule | undefined> {
    const row = await this.prisma.coupon.findUnique({ where: { code } });
    if (!row) return undefined;
    return {
      code: row.code,
      titleAr: row.titleAr,
      titleEn: row.titleEn,
      discountType: row.discountType,
      percentOff: row.percentOff,
      fixedDiscountYer: row.fixedDiscountYer,
      maxDiscountYer: row.maxDiscountYer,
      minSubtotalYer: row.minSubtotalYer,
      firstOrderOnly: row.firstOrderOnly,
      freeDelivery: row.freeDelivery,
      discountBearer: row.discountBearer,
      visibility: row.visibility,
      targetCustomerId: row.targetCustomerId,
      ownerType: row.ownerType,
      ownerSellerId: row.ownerSellerId,
      scopeSellerId: row.scopeSellerId,
      scopeCategoryId: row.scopeCategoryId,
      scopeProductId: row.scopeProductId,
      usageLimitTotal: row.usageLimitTotal,
      usageLimitPerCustomer: row.usageLimitPerCustomer,
      isDemo: row.isDemo,
      isActive: row.isActive,
      validFrom: row.validFrom.toISOString(),
      validUntil: row.validUntil.toISOString(),
    };
  }

  async findRedemption(
    customerId: string,
    code: string,
    nowMs: number,
  ): Promise<CouponRedemption | undefined> {
    const row = await this.prisma.couponRedemption.findFirst({
      where: {
        customerId,
        couponCode: code,
        status: { in: ['redeemed', 'claimed'] },
      },
      orderBy: { seq: 'desc' },
    });
    if (!row) return undefined;
    if (row.status === 'claimed' && row.claimExpiresAt.getTime() <= nowMs) {
      return undefined;
    }
    return toRedemption(row);
  }

  async couponUsageCounts(code: string, customerId: string) {
    // redeemed + مطالبة claimed غير منتهية (انتقالية قديمة) تُحتسب
    // استخداماً حتى لا يخصم إتمامان؛ المنتهية والمحرَّرة لا تُحتسب.
    const active = {
      OR: [
        { status: 'redeemed' },
        { status: 'claimed', claimExpiresAt: { gt: new Date() } },
      ],
    };
    const [total, customer] = await Promise.all([
      this.prisma.couponRedemption.count({
        where: { couponCode: code, ...active },
      }),
      this.prisma.couponRedemption.count({
        where: { couponCode: code, customerId, ...active },
      }),
    ]);
    return { total, customer };
  }

  async appendCouponAudit(entry: CouponAuditEntry): Promise<void> {
    await this.prisma.couponAuditLog.create({
      data: {
        id: entry.id,
        action: entry.action,
        customerId: entry.customerId,
        code: entry.code,
        orderId: entry.orderId ?? null,
        discountYer: entry.discountYer ?? null,
        reasonCode: entry.reasonCode ?? null,
        source: entry.source,
        at: new Date(entry.at),
      },
    });
  }

  async listCouponAudit(): Promise<CouponAuditEntry[]> {
    const rows = await this.prisma.couponAuditLog.findMany({
      orderBy: { seq: 'asc' },
    });
    return rows.map(toAudit);
  }
}
