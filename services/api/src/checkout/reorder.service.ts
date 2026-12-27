import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import {
  formatClosureMoment,
  loadPublicClosures,
} from '../seller-closure/closure-shared';
import { CheckoutService } from './checkout.service';
import {
  BilingualWarning,
  MAX_CART_LINES,
  MAX_CART_TOTAL_QTY,
  MAX_QTY_PER_LINE,
} from './checkout.types';
import {
  ReorderItemResult,
  ReorderResult,
  ReorderSkipReason,
  ReorderStoredResult,
} from './reorder.types';

/**
 * الدفعة 57 — إعادة الطلب إلى السلة بمعاملة PostgreSQL واحدة.
 *
 * ترتيب الأقفال الثابت (لا دورة مع الإتمام/السلة/الإغلاق):
 * قفل عميل الطلبات الاستشاري (كما إنشاء الطلب) ← قفل سلة العميل
 * الاستشاري (كما كل تعديلات السلة) ← صفوف بائعي العناصر مرتبة
 * بالمعرّف FOR UPDATE (كما فرض إغلاق الدفعة 55، فيتسق تحذير
 * الإغلاق) ← صفوف متغيرات العناصر مرتبة بالمعرّف FOR UPDATE
 * (كما حجز مخزون الإتمام، فيُقرأ المخزون الحالي بلا سباق).
 * لا حجز مخزون ولا طلب ولا حركة مالية: السلة وحدها تتغير،
 * وسجل العملية يُكتب آخراً بمعاملة السلة نفسها ففشل منتصف
 * المعاملة يرجع بالسلة والسجل معاً. لا fallback ذاكري.
 */

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

function badRequest(code: string, ar: string, en: string): HttpException {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class ReorderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: CheckoutService,
  ) {}

  async reorder(
    actor: AuthPrincipal,
    orderId: string,
    input: unknown,
  ): Promise<ReorderResult> {
    const idempotencyKey = this.parseBody(input);
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ orderId }))
      .digest('hex');
    const now = new Date();

    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`orders:customer:${actor.userId}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:cart:${actor.userId}`}))`;

      if (idempotencyKey) {
        const prior = await tx.orderReorderOperation.findUnique({
          where: {
            customerId_idempotencyKey: {
              customerId: actor.userId,
              idempotencyKey,
            },
          },
        });
        if (prior) {
          if (prior.requestHash !== requestHash) {
            throw bilingualError(
              HttpStatus.CONFLICT,
              'REORDER_IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم لطلب مختلف',
              'Idempotency key already used for a different order',
            );
          }
          return {
            stored: prior.result as unknown as ReorderStoredResult,
            replayed: true,
          };
        }
      }

      const order = await tx.order.findFirst({
        where: { id: orderId, customerId: actor.userId },
        select: { id: true, orderNumber: true },
      });
      if (!order) {
        throw bilingualError(
          HttpStatus.NOT_FOUND,
          'ORDER_NOT_FOUND',
          'الطلب غير موجود',
          'Order not found',
        );
      }
      const orderItems = await tx.orderItem.findMany({
        where: { orderId: order.id },
        orderBy: [{ sortOrder: 'asc' }, { seq: 'asc' }],
      });

      // أقفال بائعين ثم متغيرات بترتيب ثابت قبل قراءة الحالة/المخزون.
      const sellerIds = [
        ...new Set(
          orderItems.map((i) => i.sellerId).filter((x): x is string => !!x),
        ),
      ].sort();
      if (sellerIds.length > 0) {
        await tx.$queryRaw`
          SELECT "id" FROM "sellers"
          WHERE "id" IN (${Prisma.join(sellerIds)})
          ORDER BY "id" ASC FOR UPDATE`;
      }
      const variantIds = [...new Set(orderItems.map((i) => i.variantId))].sort();
      if (variantIds.length > 0) {
        await tx.$queryRaw`
          SELECT "id" FROM "product_variants"
          WHERE "id" IN (${Prisma.join(variantIds)})
          ORDER BY "id" ASC FOR UPDATE`;
      }

      const productIds = [...new Set(orderItems.map((i) => i.productId))];
      const products = await tx.product.findMany({
        where: { id: { in: productIds } },
        select: {
          id: true, sellerId: true, nameAr: true, nameEn: true,
          priceYer: true, status: true, archivedAt: true, deletedAt: true,
          seller: { select: { id: true, nameAr: true, nameEn: true, status: true } },
        },
      });
      const productOf = new Map(products.map((p) => [p.id, p]));
      const variants = await tx.productVariant.findMany({
        where: { id: { in: variantIds } },
        select: {
          id: true, productId: true, nameAr: true, nameEn: true,
          priceDeltaYer: true, stock: true, isActive: true, deletedAt: true,
        },
      });
      const variantOf = new Map(variants.map((v) => [v.id, v]));
      const closures = await loadPublicClosures(
        tx as never,
        products.map((p) => p.sellerId),
        now,
      );

      await tx.cart.upsert({
        where: { customerId: actor.userId },
        create: { customerId: actor.userId, updatedAt: now },
        update: {},
      });
      const cartItems = await tx.cartItem.findMany({
        where: { customerId: actor.userId },
        orderBy: { seq: 'asc' },
      });
      const cartOf = new Map(
        cartItems.map((i) => [`${i.productId}::${i.variantId}`, i]),
      );
      let lineCount = cartItems.length;
      let totalQty = cartItems.reduce((sum, i) => sum + i.quantity, 0);

      const items: ReorderItemResult[] = [];
      for (const item of orderItems) {
        const product = productOf.get(item.productId);
        const variant = variantOf.get(item.variantId);
        const existing = cartOf.get(`${item.productId}::${item.variantId}`);
        const existingQty = existing?.quantity ?? 0;
        const currentUnitPriceYer =
          product && variant && variant.productId === product.id
            ? product.priceYer + variant.priceDeltaYer
            : null;
        const priceChanged =
          currentUnitPriceYer !== null &&
          currentUnitPriceYer !== item.unitPriceYer;
        const sellerClosure = product
          ? closures.get(product.sellerId) ?? null
          : null;
        const warnings: BilingualWarning[] = [];
        if (priceChanged) {
          warnings.push({
            code: 'PRICE_CHANGED',
            messageAr: `تغيّر السعر من ${item.unitPriceYer} إلى ${currentUnitPriceYer} ريال؛ السعر الحالي هو المعتمد في السلة`,
            messageEn: `Price changed from ${item.unitPriceYer} to ${currentUnitPriceYer} YER; the current price applies in the cart`,
          });
        }
        if (sellerClosure?.state === 'active') {
          warnings.push({
            code: 'SELLER_TEMPORARILY_CLOSED',
            messageAr: `متجر ${product?.seller.nameAr ?? ''} مغلق مؤقتاً حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن؛ أُضيف للسلة ولا يمكن إتمام طلب يشمله الآن`,
            messageEn: `Store ${product?.seller.nameEn ?? ''} is temporarily closed until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time; added to cart but checkout including it is unavailable now`,
          });
        } else if (sellerClosure?.state === 'scheduled') {
          warnings.push({
            code: 'SELLER_CLOSURE_SCHEDULED',
            messageAr: `متجر ${product?.seller.nameAr ?? ''} سيغلق مؤقتاً من ${formatClosureMoment(sellerClosure.startsAt, 'ar')} حتى ${formatClosureMoment(sellerClosure.endsAt, 'ar')} بتوقيت عدن`,
            messageEn: `Store ${product?.seller.nameEn ?? ''} will close temporarily from ${formatClosureMoment(sellerClosure.startsAt, 'en')} until ${formatClosureMoment(sellerClosure.endsAt, 'en')} Aden time`,
          });
        }

        const base = {
          productId: item.productId,
          variantId: item.variantId,
          productNameAr: product?.nameAr ?? item.productNameAr,
          productNameEn: product?.nameEn ?? item.productNameEn,
          variantNameAr: variant?.nameAr ?? item.variantNameAr,
          variantNameEn: variant?.nameEn ?? item.variantNameEn,
          sellerId: product?.sellerId ?? item.sellerId,
          sellerNameAr: product?.seller.nameAr ?? item.sellerNameAr,
          sellerNameEn: product?.seller.nameEn ?? item.sellerNameEn,
          requestedQuantity: item.quantity,
          previousUnitPriceYer: item.unitPriceYer,
          currentUnitPriceYer,
          priceChanged,
          sellerClosure,
          warnings,
        };

        const unavailable = this.unavailableReason(
          product,
          variant && variant.productId === item.productId ? variant : undefined,
        );
        if (unavailable) {
          items.push({
            ...base,
            addedQuantity: 0,
            cartQuantityAfter: existingQty,
            status: 'skipped',
            reason: unavailable,
            reasons: [unavailable],
            availableStock: null,
          });
          continue;
        }

        const stock = variant!.stock;
        if (stock <= 0) {
          items.push({
            ...base,
            addedQuantity: 0,
            cartQuantityAfter: existingQty,
            status: 'skipped',
            reason: 'out_of_stock',
            reasons: ['out_of_stock'],
            availableStock: stock,
          });
          continue;
        }

        const caps: Array<{ reason: ReorderSkipReason; cap: number }> = [
          { reason: 'insufficient_stock', cap: stock - existingQty },
          { reason: 'cart_quantity_limit', cap: MAX_QTY_PER_LINE - existingQty },
          { reason: 'cart_total_limit', cap: MAX_CART_TOTAL_QTY - totalQty },
        ];
        if (!existing && lineCount >= MAX_CART_LINES) {
          caps.push({ reason: 'cart_line_limit', cap: 0 });
        }
        const added = Math.max(
          0,
          Math.min(item.quantity, ...caps.map((c) => c.cap)),
        );
        const reasons =
          added < item.quantity
            ? caps.filter((c) => c.cap < item.quantity).map((c) => c.reason)
            : [];

        if (added > 0) {
          if (existing) {
            await tx.cartItem.update({
              where: {
                customerId_productId_variantId: {
                  customerId: actor.userId,
                  productId: item.productId,
                  variantId: item.variantId,
                },
              },
              data: { quantity: existingQty + added, updatedAt: now },
            });
            existing.quantity = existingQty + added;
          } else {
            const created = await tx.cartItem.create({
              data: {
                customerId: actor.userId,
                productId: item.productId,
                variantId: item.variantId,
                sellerId: product!.sellerId,
                quantity: added,
                unitPriceAtAddYer: currentUnitPriceYer!,
                productNameAr: product!.nameAr,
                productNameEn: product!.nameEn,
                variantNameAr: variant!.nameAr,
                variantNameEn: variant!.nameEn,
                addedAt: now,
                updatedAt: now,
              },
            });
            cartOf.set(`${item.productId}::${item.variantId}`, created);
            lineCount += 1;
          }
          totalQty += added;
        }

        items.push({
          ...base,
          addedQuantity: added,
          cartQuantityAfter: existingQty + added,
          status:
            added === item.quantity
              ? 'added'
              : added > 0
                ? 'partial'
                : 'skipped',
          reason: reasons[0] ?? null,
          reasons,
          availableStock: stock,
        });
      }

      const stored: ReorderStoredResult = {
        orderId: order.id,
        orderNumber: order.orderNumber,
        items,
        summary: {
          requestedLines: items.length,
          addedLines: items.filter((i) => i.status === 'added').length,
          partialLines: items.filter((i) => i.status === 'partial').length,
          skippedLines: items.filter((i) => i.status === 'skipped').length,
          requestedUnits: items.reduce((s, i) => s + i.requestedQuantity, 0),
          addedUnits: items.reduce((s, i) => s + i.addedQuantity, 0),
        },
      };
      if (stored.summary.addedUnits > 0) {
        await tx.cart.update({
          where: { customerId: actor.userId },
          data: { updatedAt: now },
        });
      }
      // سجل العملية/التدقيق آخراً: فشله يرجع بالسلة كلها.
      await tx.orderReorderOperation.create({
        data: {
          id: randomUUID(),
          customerId: actor.userId,
          orderId: order.id,
          idempotencyKey: idempotencyKey ?? null,
          requestHash,
          result: stored as unknown as Prisma.InputJsonValue,
          addedUnits: stored.summary.addedUnits,
          skippedLines: stored.summary.skippedLines,
          createdAt: now,
        },
      });
      return { stored, replayed: false };
    });

    const cart = await this.checkout.getCart(actor);
    return { ...outcome.stored, replayed: outcome.replayed, cart };
  }

  private unavailableReason(
    product:
      | {
          status: string;
          archivedAt: Date | null;
          deletedAt: Date | null;
          seller: { status: string };
        }
      | undefined,
    variant:
      | { productId: string; isActive: boolean; deletedAt: Date | null }
      | undefined,
  ): ReorderSkipReason | null {
    if (!product || product.deletedAt) return 'product_deleted';
    if (product.archivedAt) return 'product_archived';
    if (product.status !== 'published') return 'product_unpublished';
    if (product.seller.status !== 'active') return 'seller_suspended';
    if (!variant || variant.deletedAt) return 'variant_deleted';
    if (!variant.isActive) return 'variant_inactive';
    return null;
  }

  private parseBody(input: unknown): string | undefined {
    if (input === undefined || input === null) return undefined;
    if (typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest(
        'INVALID_REORDER',
        'بيانات إعادة الطلب غير صالحة',
        'Invalid reorder request',
      );
    }
    const dto = input as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'idempotencyKey') {
        throw badRequest(
          'UNKNOWN_FIELD',
          `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`,
        );
      }
    }
    const key = dto.idempotencyKey;
    if (key === undefined || key === null) return undefined;
    if (typeof key !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw badRequest(
        'INVALID_IDEMPOTENCY_KEY',
        'مفتاح عدم التكرار غير صالح',
        'Invalid idempotency key',
      );
    }
    return key;
  }
}
