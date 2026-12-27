import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import {
  MAX_CART_LINES,
  MAX_CART_TOTAL_QTY,
  MAX_QTY_PER_LINE,
} from '../checkout/checkout.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { MAX_FAVORITES } from '../discovery/discovery.service';

/**
 * الدفعة 27 — مزامنة إجراءات عدم الاتصال الآمنة (PWA العميل):
 * مفضلة وسلة محلية فقط. لا إتمام طلب ولا دفع ولا تحصيل COD دون
 * اتصال أبداً؛ أي نوع آخر يُرفض صراحة لكل إجراء.
 *
 * كل إجراء معاملة PostgreSQL واحدة: مطالبة بمفتاح عدم تكرار فريد
 * لكل عميل + تطبيق الأثر + حفظ النتيجة، فإعادة الإرسال بعد انقطاع
 * أو إعادة تشغيل تعيد النتيجة المحفوظة (duplicate) بلا أثر ثانٍ.
 * تعرّض السعر/المخزون يُحسم خادمياً لحظة المزامنة: سعر مختلف عن
 * المتوقع أو مخزون غير كافٍ = conflict بلا تطبيق، ويُعرض الحالي
 * للمستخدم ليؤكد بإجراء جديد بمفتاح جديد. الإتمام المتصل يبقى
 * الحاسم النهائي للسعر والمخزون كما كان.
 */
export const SYNC_ACTION_TYPES = [
  'favorite.add',
  'favorite.remove',
  'cart.add',
  'cart.remove',
] as const;
export type SyncActionType = (typeof SYNC_ACTION_TYPES)[number];

export interface SyncActionResult {
  key: string;
  type: string;
  status: 'applied' | 'duplicate' | 'conflict' | 'rejected';
  code?: string;
  messageAr: string;
  productId?: string;
  variantId?: string;
  expectedUnitPriceYer?: number;
  currentUnitPriceYer?: number;
  availableStock?: number;
  quantityInCart?: number;
}

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
const MAX_ACTIONS_PER_BATCH = 50;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}

interface ParsedAction {
  key: string;
  type: string;
  productId: string;
  variantId?: string;
  quantity: number;
  expectedUnitPriceYer?: number;
}

@Injectable()
export class OfflineSyncService {
  constructor(private readonly prisma: PrismaService) {}

  async syncActions(user: AuthPrincipal, body: unknown) {
    const dto = (body && typeof body === 'object' ? body : {}) as Record<
      string,
      unknown
    >;
    for (const key of Object.keys(dto)) {
      if (key !== 'actions') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    if (!Array.isArray(dto.actions) || dto.actions.length === 0) {
      throw bad('ACTIONS_REQUIRED', 'قائمة الإجراءات مطلوبة', 'Actions are required');
    }
    if (dto.actions.length > MAX_ACTIONS_PER_BATCH) {
      throw bad(
        'TOO_MANY_ACTIONS',
        `الحد الأقصى ${MAX_ACTIONS_PER_BATCH} إجراء في المزامنة الواحدة`,
        `At most ${MAX_ACTIONS_PER_BATCH} actions per sync`,
      );
    }
    const results: SyncActionResult[] = [];
    for (const raw of dto.actions) {
      results.push(await this.syncOne(user.userId, raw));
    }
    return { results };
  }

  private parse(raw: unknown): ParsedAction | SyncActionResult {
    const dto = (raw && typeof raw === 'object' ? raw : {}) as Record<
      string,
      unknown
    >;
    const key = typeof dto.key === 'string' ? dto.key.trim() : '';
    const type = typeof dto.type === 'string' ? dto.type.trim() : '';
    if (!KEY_PATTERN.test(key)) {
      return {
        key: key || '(missing)',
        type: type || '(missing)',
        status: 'rejected',
        code: 'INVALID_IDEMPOTENCY_KEY',
        messageAr: 'مفتاح عدم التكرار غير صالح، لم يُطبَّق الإجراء',
      };
    }
    const allowed = [
      'key',
      'type',
      'productId',
      'variantId',
      'quantity',
      'expectedUnitPriceYer',
    ];
    for (const field of Object.keys(dto)) {
      if (!allowed.includes(field)) {
        return {
          key,
          type,
          status: 'rejected',
          code: 'UNKNOWN_FIELD',
          messageAr: `حقل غير معروف: ${field}، لم يُطبَّق الإجراء`,
        };
      }
    }
    const productId =
      typeof dto.productId === 'string' ? dto.productId.trim() : '';
    const variantId =
      typeof dto.variantId === 'string' ? dto.variantId.trim() : undefined;
    const quantity = dto.quantity === undefined ? 1 : dto.quantity;
    const expected = dto.expectedUnitPriceYer;
    if (
      !productId ||
      productId.length > 128 ||
      (variantId !== undefined && (!variantId || variantId.length > 128)) ||
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QTY_PER_LINE ||
      (expected !== undefined &&
        (typeof expected !== 'number' ||
          !Number.isInteger(expected) ||
          expected < 0))
    ) {
      return {
        key,
        type,
        status: 'rejected',
        code: 'INVALID_ACTION',
        messageAr: 'بيانات الإجراء غير صالحة، لم يُطبَّق',
      };
    }
    return {
      key,
      type,
      productId,
      variantId,
      quantity,
      expectedUnitPriceYer: expected as number | undefined,
    };
  }

  private async syncOne(
    customerId: string,
    raw: unknown,
  ): Promise<SyncActionResult> {
    const parsed = this.parse(raw);
    if ('status' in parsed) return parsed;
    const action = parsed;
    return this.prisma.$transaction(async (tx) => {
      // مطالبة ذرية: القيد الفريد (عميل، مفتاح) يحسم التزامن وإعادة
      // الإرسال؛ ON CONFLICT DO NOTHING ينتظر معاملة متزامنة ثم يرى
      // نتيجتها المحفوظة فلا أثر ثانياً أبداً.
      const claim = await tx.offlineSyncAction.createMany({
        data: [
          {
            id: randomUUID(),
            customerId,
            idempotencyKey: action.key,
            actionType: action.type,
            status: 'rejected',
            result: {},
          },
        ],
        skipDuplicates: true,
      });
      if (claim.count === 0) {
        const existing = await tx.offlineSyncAction.findUnique({
          where: {
            customerId_idempotencyKey: {
              customerId,
              idempotencyKey: action.key,
            },
          },
        });
        const stored = (existing?.result ?? {}) as unknown as SyncActionResult;
        return { ...stored, key: action.key, type: action.type, status: 'duplicate' as const };
      }
      const result = await this.apply(tx, customerId, action);
      await tx.offlineSyncAction.update({
        where: {
          customerId_idempotencyKey: {
            customerId,
            idempotencyKey: action.key,
          },
        },
        data: {
          status: result.status,
          result: result as unknown as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
      });
      return result;
    });
  }

  private async publicProduct(tx: Prisma.TransactionClient, productId: string) {
    const row = await tx.product.findUnique({
      where: { id: productId },
      include: {
        seller: { select: { id: true, status: true } },
        variants: {
          where: { deletedAt: null, isActive: true },
          select: { id: true, nameAr: true, nameEn: true, priceDeltaYer: true, stock: true },
        },
      },
    });
    if (!row || row.status !== 'published' || row.deletedAt || row.seller.status !== 'active') {
      return null;
    }
    return row;
  }

  private async apply(
    tx: Prisma.TransactionClient,
    customerId: string,
    action: ParsedAction,
  ): Promise<SyncActionResult> {
    const base = { key: action.key, type: action.type, productId: action.productId };
    if (!(SYNC_ACTION_TYPES as readonly string[]).includes(action.type)) {
      return {
        ...base,
        status: 'rejected',
        code: 'OFFLINE_ACTION_NOT_ALLOWED',
        messageAr:
          'هذا الإجراء لا يُزامَن دون اتصال؛ الإتمام والدفع والتحصيل يتطلبان اتصالاً وحسماً خادمياً لحظياً',
      };
    }

    if (action.type === 'favorite.remove') {
      await tx.customerFavorite.deleteMany({
        where: { customerId, productId: action.productId },
      });
      return { ...base, status: 'applied', messageAr: 'أُزيل من المفضلة' };
    }
    if (action.type === 'cart.remove') {
      if (!action.variantId) {
        return { ...base, status: 'rejected', code: 'INVALID_ACTION', messageAr: 'المتغير مطلوب لإزالة عنصر السلة' };
      }
      await tx.cartItem.deleteMany({
        where: { customerId, productId: action.productId, variantId: action.variantId },
      });
      return { ...base, variantId: action.variantId, status: 'applied', messageAr: 'أُزيل من السلة' };
    }

    const product = await this.publicProduct(tx, action.productId);
    if (!product) {
      return {
        ...base,
        status: 'rejected',
        code: 'PRODUCT_NOT_FOUND',
        messageAr: 'المنتج غير متاح حالياً (أُخفي أو أُوقف)، لم يُطبَّق الإجراء',
      };
    }

    if (action.type === 'favorite.add') {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorites:' + customerId}))`;
      const existing = await tx.customerFavorite.findUnique({
        where: { customerId_productId: { customerId, productId: product.id } },
      });
      if (existing) {
        return { ...base, status: 'applied', messageAr: 'موجود في مفضلتك أصلاً' };
      }
      const count = await tx.customerFavorite.count({ where: { customerId } });
      if (count >= MAX_FAVORITES) {
        return {
          ...base,
          status: 'conflict',
          code: 'FAVORITES_FULL',
          messageAr: `المفضلة ممتلئة (الحد ${MAX_FAVORITES})، لم يُضف المنتج`,
        };
      }
      const prices = product.variants.map((v) => product.priceYer + v.priceDeltaYer);
      await tx.customerFavorite.create({
        data: {
          customerId,
          productId: product.id,
          nameSnapshotAr: product.nameAr,
          priceSnapshotYer: prices.length ? Math.min(...prices) : null,
        },
      });
      return { ...base, status: 'applied', messageAr: 'حُفظ في المفضلة' };
    }

    // cart.add — حسم سعر ومخزون خادمي لحظة المزامنة.
    const variant = product.variants.find((v) => v.id === action.variantId);
    if (!action.variantId || !variant) {
      return {
        ...base,
        variantId: action.variantId,
        status: 'rejected',
        code: 'VARIANT_NOT_FOUND',
        messageAr: 'متغير المنتج غير متاح حالياً، لم يُضف إلى السلة',
      };
    }
    const currentUnitPriceYer = product.priceYer + variant.priceDeltaYer;
    if (
      action.expectedUnitPriceYer !== undefined &&
      action.expectedUnitPriceYer !== currentUnitPriceYer
    ) {
      return {
        ...base,
        variantId: variant.id,
        status: 'conflict',
        code: 'PRICE_CHANGED',
        messageAr: `تغيّر السعر من ${action.expectedUnitPriceYer} إلى ${currentUnitPriceYer} ريال أثناء انقطاع الاتصال، لم يُضف بعد — أكّد بالسعر الحالي إن أردت`,
        expectedUnitPriceYer: action.expectedUnitPriceYer,
        currentUnitPriceYer,
        availableStock: Math.max(0, variant.stock),
      };
    }

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'checkout:cart:' + customerId}))`;
    await tx.cart.upsert({
      where: { customerId },
      create: { customerId },
      update: {},
    });
    const items = await tx.cartItem.findMany({ where: { customerId } });
    const existing = items.find(
      (i) => i.productId === product.id && i.variantId === variant.id,
    );
    const mergedQuantity = (existing?.quantity ?? 0) + action.quantity;
    const conflict = (code: string, messageAr: string): SyncActionResult => ({
      ...base,
      variantId: variant.id,
      status: 'conflict',
      code,
      messageAr,
      currentUnitPriceYer,
      availableStock: Math.max(0, variant.stock - (existing?.quantity ?? 0)),
      quantityInCart: existing?.quantity ?? 0,
    });
    if (variant.stock <= 0 || mergedQuantity > variant.stock) {
      return conflict(
        'INSUFFICIENT_STOCK',
        variant.stock <= 0
          ? 'نفد مخزون هذا المنتج أثناء انقطاع الاتصال، لم يُضف إلى السلة'
          : `المخزون المتاح الآن ${Math.max(0, variant.stock - (existing?.quantity ?? 0))} فقط، لم تُضف الكمية المطلوبة`,
      );
    }
    if (mergedQuantity > MAX_QTY_PER_LINE) {
      return conflict('QUANTITY_LIMIT', `حد الكمية للمنتج الواحد ${MAX_QTY_PER_LINE}، لم تُضف الكمية`);
    }
    if (items.length + (existing ? 0 : 1) > MAX_CART_LINES) {
      return conflict('LINE_LIMIT', `سلتك ممتلئة (حد ${MAX_CART_LINES} منتجاً)، لم يُضف`);
    }
    const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
    if (totalQuantity + action.quantity > MAX_CART_TOTAL_QTY) {
      return conflict('TOTAL_LIMIT', `حد إجمالي كمية السلة ${MAX_CART_TOTAL_QTY}، لم تُضف الكمية`);
    }
    const now = new Date();
    if (existing) {
      await tx.cartItem.update({
        where: {
          customerId_productId_variantId: {
            customerId,
            productId: product.id,
            variantId: variant.id,
          },
        },
        data: { quantity: mergedQuantity, updatedAt: now },
      });
    } else {
      await tx.cartItem.create({
        data: {
          customerId,
          productId: product.id,
          variantId: variant.id,
          sellerId: product.sellerId,
          quantity: action.quantity,
          unitPriceAtAddYer: currentUnitPriceYer,
          productNameAr: product.nameAr,
          productNameEn: product.nameEn,
          variantNameAr: variant.nameAr,
          variantNameEn: variant.nameEn,
        },
      });
    }
    return {
      ...base,
      variantId: variant.id,
      status: 'applied',
      messageAr: 'أُضيف إلى السلة بالسعر والمخزون الحاليين',
      currentUnitPriceYer,
      availableStock: Math.max(0, variant.stock - mergedQuantity),
      quantityInCart: mergedQuantity,
    };
  }
}
