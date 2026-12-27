import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { slugifyProduct } from '../catalog/catalog.search';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { DeliveryService } from '../delivery/delivery.service';
import {
  STORAGE_ADAPTER, StorageAdapter, assertStorageKey,
} from '../product-images/storage.adapter';
import { parseCsv, toCsv } from './csv';
import { applyStockAlertTransitions, stockLevel } from './stock-alerts';
import {
  captureFavoriteStockBefore,
  enqueueFavoriteAlerts,
  enqueueFavoriteBackInStockTransitions,
  FavoriteStockBefore,
} from '../discovery/favorite-alerts';
import { claimFirstPublishAndNotifyFollowers } from '../store-follows/first-publish';
import { evaluateSavedListPriceDrops } from '../saved-lists/price-drop-alerts';

/**
 * الدفعة 21: عمليات بائع ومخزون متقدمة.
 * تنبيهات منخفض/نفاد/عودة، تعديل مخزون يدوي مدقّق بسبب ومرجع
 * عدم تكرار ومنع سالب بقفل صف، حد لكل متغير، نسخ منتج، أرشفة/
 * استعادة/إخفاء جماعي بعزل بائع وصلاحيات إدارة فرعية (الحارس)،
 * واستيراد/تصدير CSV آمن بمعاينة وأخطاء صف وكل-أو-لا-شيء.
 * لا تنفيذ جزئي صامت ولا SMS/FCM مدّعى.
 */

const TX = { maxWait: 30_000, timeout: 30_000 };
const ARABIC = /[\u0600-\u06FF]/;
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function conflict(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.CONFLICT, code, ar, en);
}
function notFound(what: 'product' | 'variant') {
  return what === 'product'
    ? bilingualError(HttpStatus.NOT_FOUND, 'PRODUCT_NOT_FOUND', 'المنتج غير موجود', 'Product not found')
    : bilingualError(HttpStatus.NOT_FOUND, 'VARIANT_NOT_FOUND', 'المتغير غير موجود', 'Variant not found');
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function rejectUnknown(body: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
    }
  }
}
function reqReason(body: Record<string, unknown>): { reasonAr: string; reasonEn: string } {
  const reasonAr = body.reasonAr;
  if (typeof reasonAr !== 'string' || reasonAr.trim().length < 3 || reasonAr.trim().length > 500) {
    throw bad('REASON_REQUIRED', 'سبب العملية بالعربية مطلوب (3 أحرف على الأقل)', 'Arabic reason is required');
  }
  const reasonEn = body.reasonEn;
  if (reasonEn !== undefined && (typeof reasonEn !== 'string' || reasonEn.length > 500)) {
    throw bad('INVALID_REASON', 'السبب الإنجليزي غير صالح', 'Invalid English reason');
  }
  return { reasonAr: reasonAr.trim(), reasonEn: (reasonEn as string | undefined)?.trim() ?? '' };
}
function optIdempotencyKey(body: Record<string, unknown>): string | undefined {
  const v = body.idempotencyKey;
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !IDEMPOTENCY_PATTERN.test(v)) {
    throw bad('INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار غير صالح', 'Invalid idempotency key');
  }
  return v;
}
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export const EXPORT_HEADERS = [
  'product_sku', 'product_name_ar', 'product_name_en', 'category_id',
  'description_ar', 'description_en', 'price_yer', 'status', 'archived',
  'low_stock_threshold', 'tags', 'variant_sku', 'variant_name_ar',
  'variant_name_en', 'price_delta_yer', 'stock',
  'variant_low_stock_threshold', 'effective_low_stock_threshold',
  'is_active', 'attributes', 'seller_id', 'is_demo',
] as const;

const IMPORT_REQUIRED = [
  'product_sku', 'product_name_ar', 'category_id', 'price_yer',
  'variant_sku', 'variant_name_ar', 'stock',
];
const IMPORT_OPTIONAL = [
  'product_name_en', 'description_ar', 'description_en', 'status',
  'archived', 'low_stock_threshold', 'tags', 'variant_name_en',
  'price_delta_yer', 'variant_low_stock_threshold',
  'effective_low_stock_threshold', 'is_active', 'attributes',
  'seller_id', 'is_demo',
];

interface ImportRowError { line: number; field: string; messageAr: string }
interface ImportVariant {
  line: number; sku: string; nameAr: string; nameEn: string;
  priceDeltaYer: number; stock: number;
  lowStockThreshold: number | null | undefined; isActive: boolean;
  attributes: Record<string, string>;
}
interface ImportProduct {
  sku: string; nameAr: string; nameEn: string; categoryId: string;
  descriptionAr: string; descriptionEn: string; priceYer: number;
  status: 'draft' | 'published' | undefined;
  lowStockThreshold: number | undefined; tags: string[] | undefined;
  variants: ImportVariant[]; firstLine: number;
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: DeliveryService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  private async processOutboxInline(): Promise<void> {
    if (process.env.OUTBOX_INLINE_PROCESSING === 'false') return;
    await this.delivery.processOutboxNow().catch(() => undefined);
  }

  private requireSeller(user: AuthPrincipal): string {
    if (!user.sellerId) {
      throw bilingualError(HttpStatus.FORBIDDEN, 'SELLER_STORE_MISSING',
        'حساب البائع غير مرتبط بمتجر', 'Seller account is not linked to a store');
    }
    return user.sellerId;
  }

  private async requireActiveSeller(
    tx: Prisma.TransactionClient | PrismaService,
    sellerId: string,
  ): Promise<void> {
    const seller = await tx.seller.findUnique({
      where: { id: sellerId }, select: { status: true },
    });
    if (!seller || seller.status !== 'active') {
      throw bilingualError(HttpStatus.FORBIDDEN, 'SELLER_SUSPENDED',
        'متجرك موقوف مؤقتاً من الإدارة، لا يمكن تعديل المخزون أو المنتجات حتى إعادة التفعيل',
        'Your store is suspended by admin; inventory changes are blocked until reactivation');
    }
  }

  // ---------- تنبيهات وحركات ----------

  async alerts(sellerId: string | null) {
    const variants = await this.prisma.productVariant.findMany({
      where: {
        deletedAt: null, isActive: true,
        ...(sellerId ? { sellerId } : {}),
        product: { deletedAt: null, archivedAt: null },
      },
      include: {
        product: {
          select: {
            id: true, nameAr: true, nameEn: true, sku: true, status: true,
            lowStockThreshold: true, sellerId: true, isDemo: true,
            seller: { select: { nameAr: true, nameEn: true } },
          },
        },
      },
      orderBy: [{ stock: 'asc' }, { sku: 'asc' }],
      take: 1000,
    });
    const data = variants
      .map((v) => {
        const threshold = v.lowStockThreshold ?? v.product.lowStockThreshold;
        const level = stockLevel(v.stock, threshold);
        return {
          variantId: v.id, variantSku: v.sku, variantNameAr: v.nameAr, variantNameEn: v.nameEn,
          productId: v.productId, productSku: v.product.sku,
          productNameAr: v.product.nameAr, productNameEn: v.product.nameEn, productStatus: v.product.status,
          sellerId: v.sellerId, sellerNameAr: v.product.seller.nameAr, sellerNameEn: v.product.seller.nameEn,
          stock: v.stock, threshold,
          variantThreshold: v.lowStockThreshold,
          productThreshold: v.product.lowStockThreshold,
          level, isDemo: v.product.isDemo,
        };
      })
      .filter((a) => a.level !== 'ok');
    return {
      data,
      meta: {
        count: data.length,
        lowCount: data.filter((a) => a.level === 'low').length,
        outCount: data.filter((a) => a.level === 'out').length,
        channel: 'in_app',
        noteAr: 'تنبيهات داخلية فقط؛ لا SMS ولا FCM مفعّل',
      },
    };
  }

  async movements(
    sellerId: string | null,
    params: { variantId?: string; productId?: string; type?: string; limit?: string },
  ) {
    const limit = Math.min(200, Math.max(1, Number(params.limit ?? 50) || 50));
    const rows = await this.prisma.stockMovement.findMany({
      where: {
        ...(sellerId ? { sellerId } : {}),
        ...(params.variantId ? { variantId: params.variantId } : {}),
        ...(params.productId ? { productId: params.productId } : {}),
        ...(params.type ? { type: params.type } : {}),
      },
      include: {
        variant: { select: { sku: true, nameAr: true, nameEn: true } },
        product: { select: { sku: true, nameAr: true, nameEn: true } },
      },
      orderBy: { seq: 'desc' },
      take: limit,
    });
    const data = rows.map((m) => ({
      id: m.id, type: m.type, quantityDelta: m.quantityDelta,
      stockBefore: m.stockBefore, stockAfter: m.stockAfter,
      referenceType: m.referenceType, referenceId: m.referenceId,
      reasonAr: m.reasonAr, reasonEn: m.reasonEn,
      actorUserId: m.actorUserId, actorRole: m.actorRole,
      productId: m.productId, productSku: m.product.sku,
      productNameAr: m.product.nameAr, productNameEn: m.product.nameEn,
      variantId: m.variantId, variantSku: m.variant.sku,
      variantNameAr: m.variant.nameAr, variantNameEn: m.variant.nameEn, sellerId: m.sellerId,
      createdAt: m.createdAt.toISOString(),
    }));
    return { data, meta: { count: data.length } };
  }

  // ---------- تعديل مخزون يدوي وحد متغير ----------

  async adjustStock(
    user: AuthPrincipal,
    variantId: string,
    body: unknown,
    scopeSellerId: string | null,
  ) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['delta', 'setTo', 'reasonAr', 'reasonEn', 'idempotencyKey']);
    const { reasonAr, reasonEn } = reqReason(body);
    const hasDelta = body.delta !== undefined;
    const hasSetTo = body.setTo !== undefined;
    if (hasDelta === hasSetTo) {
      throw bad('INVALID_ADJUSTMENT', 'أرسل delta أو setTo واحداً فقط', 'Send exactly one of delta or setTo');
    }
    if (hasDelta && (!Number.isInteger(body.delta) || body.delta === 0
      || Math.abs(body.delta as number) > 1_000_000)) {
      throw bad('INVALID_ADJUSTMENT', 'delta عدد صحيح غير صفر ضمن مليون', 'delta must be a non-zero integer');
    }
    if (hasSetTo && (!Number.isInteger(body.setTo) || (body.setTo as number) < 0
      || (body.setTo as number) > 1_000_000)) {
      throw bad('INVALID_ADJUSTMENT', 'setTo عدد صحيح غير سالب ضمن مليون', 'setTo must be a non-negative integer');
    }
    const key = optIdempotencyKey(body) ?? `manual-${randomUUID()}`;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      // دفعة 53: لقطة انتقال المفضلة بقفل المنتج قبل قفل صف
      // المتغير (ترتيب أقفال موحد مع بقية مسارات الزيادة).
      const peek = await tx.productVariant.findUnique({
        where: { id: variantId },
        select: { productId: true, sellerId: true, deletedAt: true },
      });
      if (!peek || peek.deletedAt
        || (scopeSellerId && peek.sellerId !== scopeSellerId)) {
        throw notFound('variant');
      }
      const favoriteBefore = await captureFavoriteStockBefore(tx, [peek.productId]);
      // قفل صف المتغير يسلسل التعديل مع بيع آخر قطعة وتعديل آخر.
      const locked = await tx.$queryRaw<Array<{
        id: string; product_id: string; seller_id: string; stock: number;
        sku: string; deleted_at: Date | null;
      }>>`
        SELECT "id", "product_id", "seller_id", "stock", "sku", "deleted_at"
        FROM "product_variants" WHERE "id" = ${variantId} FOR UPDATE`;
      const variant = locked[0];
      if (!variant || variant.deleted_at
        || (scopeSellerId && variant.seller_id !== scopeSellerId)) {
        throw notFound('variant');
      }
      if (scopeSellerId) await this.requireActiveSeller(tx, scopeSellerId);
      const existing = await tx.stockMovement.findUnique({
        where: {
          type_referenceType_referenceId_variantId: {
            type: 'manual_adjust', referenceType: 'manual_adjust',
            referenceId: key, variantId,
          },
        },
      });
      const delta = hasDelta
        ? (body.delta as number)
        : (body.setTo as number) - variant.stock;
      if (existing) {
        if (hasSetTo && existing.stockAfter !== (body.setTo as number)) {
          throw conflict('IDEMPOTENCY_CONFLICT',
            'مفتاح عدم التكرار مستخدم بكمية مختلفة', 'Idempotency key already used with a different quantity');
        }
        if (hasDelta && existing.quantityDelta !== delta) {
          throw conflict('IDEMPOTENCY_CONFLICT',
            'مفتاح عدم التكرار مستخدم بكمية مختلفة', 'Idempotency key already used with a different quantity');
        }
        return {
          variantId, productId: variant.product_id, sku: variant.sku,
          stockBefore: existing.stockBefore, stockAfter: existing.stockAfter,
          quantityDelta: existing.quantityDelta, alreadyApplied: true,
          movementId: existing.id,
        };
      }
      if (delta === 0) {
        return {
          variantId, productId: variant.product_id, sku: variant.sku,
          stockBefore: variant.stock, stockAfter: variant.stock,
          quantityDelta: 0, alreadyApplied: false, movementId: null,
        };
      }
      const stockAfter = variant.stock + delta;
      if (stockAfter < 0) {
        throw conflict('INSUFFICIENT_STOCK',
          `المخزون الحالي ${variant.stock} لا يكفي لإنقاص ${-delta}؛ لم يتغير شيء`,
          `Current stock ${variant.stock} cannot decrease by ${-delta}; nothing changed`);
      }
      await tx.productVariant.update({
        where: { id: variantId },
        data: { stock: stockAfter, updatedAt: now },
      });
      const movement = await tx.stockMovement.create({
        data: {
          id: `smov-${randomUUID()}`, productId: variant.product_id,
          variantId, sellerId: variant.seller_id, type: 'manual_adjust',
          quantityDelta: delta, stockBefore: variant.stock, stockAfter,
          referenceType: 'manual_adjust', referenceId: key,
          reasonAr, reasonEn: reasonEn || null,
          actorUserId: user.userId, actorRole: user.role, createdAt: now,
        },
      });
      await tx.product.update({
        where: { id: variant.product_id },
        data: { version: { increment: 1 }, updatedAt: now },
      });
      await applyStockAlertTransitions(tx, [variantId], movement.id, now);
      // تنبيه مفضلة عند عودة منتج نافد كلياً بتعديل يدوي (53).
      await enqueueFavoriteBackInStockTransitions(
        tx, favoriteBefore, `manual-adjust:${key}`, now);
      return {
        variantId, productId: variant.product_id, sku: variant.sku,
        stockBefore: variant.stock, stockAfter, quantityDelta: delta,
        alreadyApplied: false, movementId: movement.id,
      };
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  async setVariantThreshold(
    user: AuthPrincipal,
    variantId: string,
    body: unknown,
    scopeSellerId: string | null,
  ) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['lowStockThreshold']);
    const value = body.lowStockThreshold;
    if (value !== null && (!Number.isInteger(value) || (value as number) < 0
      || (value as number) > 100_000)) {
      throw bad('INVALID_LOW_STOCK_THRESHOLD',
        'حد المتغير عدد صحيح غير سالب أو null للوراثة من المنتج',
        'Variant threshold must be a non-negative integer or null to inherit');
    }
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.findUnique({
        where: { id: variantId },
        include: { product: { select: { lowStockThreshold: true } } },
      });
      if (!variant || variant.deletedAt
        || (scopeSellerId && variant.sellerId !== scopeSellerId)) {
        throw notFound('variant');
      }
      if (scopeSellerId) await this.requireActiveSeller(tx, scopeSellerId);
      await tx.productVariant.update({
        where: { id: variantId },
        data: { lowStockThreshold: value as number | null, updatedAt: now },
      });
      await tx.productAuditLog.create({
        data: {
          id: `paudit-${randomUUID()}`, productId: variant.productId,
          sellerId: variant.sellerId, action: 'variant_threshold_updated',
          actorUserId: user.userId, actorRole: user.role,
          reasonAr: value === null
            ? `حد تنبيه المتغير ${variant.sku}: وراثة حد المنتج`
            : `حد تنبيه المتغير ${variant.sku}: ${value}`,
          at: now,
        },
      });
      await applyStockAlertTransitions(
        tx, [variantId], `threshold:${variantId}:${now.getTime()}`, now);
      return {
        variantId, sku: variant.sku, stock: variant.stock,
        variantThreshold: value as number | null,
        productThreshold: variant.product.lowStockThreshold,
        effectiveThreshold: (value as number | null) ?? variant.product.lowStockThreshold,
      };
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  // ---------- نسخ وأرشفة واستعادة وإخفاء جماعي ----------

  private async uniqueSku(
    tx: Prisma.TransactionClient,
    sellerId: string,
    base: string,
    taken: Set<string>,
  ): Promise<string> {
    for (let n = 1; n <= 999; n++) {
      const suffix = n === 1 ? '-COPY' : `-COPY${n}`;
      const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
      if (taken.has(candidate.toLowerCase())) continue;
      const clashProduct = await tx.product.findFirst({
        where: {
          sellerId, deletedAt: null,
          sku: { equals: candidate, mode: 'insensitive' },
        },
        select: { id: true },
      });
      const clashVariant = await tx.productVariant.findFirst({
        where: {
          sellerId, deletedAt: null,
          sku: { equals: candidate, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!clashProduct && !clashVariant) {
        taken.add(candidate.toLowerCase());
        return candidate;
      }
    }
    throw conflict('SKU_EXHAUSTED', 'تعذر توليد SKU فريد للنسخة', 'Could not generate a unique copy SKU');
  }

  async duplicateProduct(
    user: AuthPrincipal,
    productId: string,
    body: unknown,
    scopeSellerId: string | null,
  ) {
    const input = isRecord(body) ? body : {};
    rejectUnknown(input, ['copyStock', 'idempotencyKey']);
    if (input.copyStock !== undefined && typeof input.copyStock !== 'boolean') {
      throw bad('INVALID_BODY', 'copyStock قيمة منطقية', 'copyStock must be boolean');
    }
    const copyStock = input.copyStock === true;
    const key = optIdempotencyKey(input);
    const requestHash = sha256(JSON.stringify({
      action: 'duplicate', productId, copyStock, scopeSellerId,
    }));
    const now = new Date();
    // مفاتيح كائنات جديدة كُتبت في التخزين قبل التزام المعاملة؛
    // أي فشل يحذفها تعويضاً فلا منتج نصف منسوخ ولا ملف يتيم،
    // وما تعذّر حذفه يلتقطه تنظيف الصور كيتيم غير مرجعي بعد ساعة.
    const writtenKeys: string[] = [];
    let result: Record<string, unknown>;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        if (key) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'duplicate:' + user.userId + ':' + key}))`;
          const existing = await tx.productBulkOperation.findUnique({
            where: {
              actorUserId_idempotencyKey: {
                actorUserId: user.userId, idempotencyKey: key,
              },
            },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              throw conflict('IDEMPOTENCY_CONFLICT',
                'مفتاح عدم التكرار مستخدم بطلب مختلف', 'Idempotency key already used with a different request');
            }
            return {
              ...(existing.result as Record<string, unknown>),
              alreadyApplied: true,
            };
          }
        }
        const source = await tx.product.findUnique({
          where: { id: productId },
          include: {
            variants: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } },
            tags: { orderBy: { sortOrder: 'asc' } },
          },
        });
        if (!source || source.deletedAt
          || (scopeSellerId && source.sellerId !== scopeSellerId)) {
          throw notFound('product');
        }
        if (scopeSellerId) await this.requireActiveSeller(tx, scopeSellerId);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-sku:' + source.sellerId}))`;
        // قفل صور المصدر نفسه الذي يستخدمه حذف/ربط الصور: لا حذف
        // صورة أثناء نسخها ولا نسخ صورة حُذفت للتو.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'product-images:' + source.id}))`;
        const allImages = await tx.productImage.findMany({
          where: { productId: source.id },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        });
        // المعتمدة السليمة فقط: ready بملكية بائع المنتج نفسه.
        // المحجورة/المعلقة/المرفوضة (pending/deleted) لا تُنسخ.
        const readyImages = allImages.filter((i) => i.status === 'ready');
        const skippedNotReady = allImages.filter(
          (i) => i.status === 'pending').length;
        for (const img of readyImages) {
          if (img.sellerId !== null && img.sellerId !== source.sellerId) {
            throw conflict('IMAGE_OWNER_MISMATCH',
              'صورة مصدر بملكية بائع آخر؛ أوقف النسخ ولم يُنشأ شيء',
              'A source image belongs to another seller; duplicate aborted, nothing created');
          }
        }
        // قراءة ملفات المصدر والتحقق منها قبل إنشاء أي شيء:
        // مفقود/تالف البصمة يوقف النسخ صراحة بلا أثر جزئي.
        interface PreparedImage {
          source: (typeof readyImages)[number];
          files: Array<{ role: 'original' | 'thumb' | 'medium' | 'large'; key: string; data: Buffer }>;
        }
        const prepared: PreparedImage[] = [];
        for (const img of readyImages) {
          if (!img.mimeType) continue; // رابط قديم موسوم، يُنسخ كمرجع أدناه
          const roles = [
            ['original', img.storageKey], ['thumb', img.thumbKey],
            ['medium', img.mediumKey], ['large', img.largeKey],
          ] as const;
          const files: PreparedImage['files'] = [];
          for (const [role, storageKey] of roles) {
            if (!storageKey) {
              throw conflict('IMAGE_FILE_MISSING',
                'ملف صورة مصدر ناقص؛ أوقف النسخ ولم يُنشأ شيء',
                'A source image file is missing; duplicate aborted, nothing created');
            }
            assertStorageKey(storageKey);
            let data: Buffer;
            try {
              data = await this.storage.get(storageKey);
            } catch {
              throw conflict('IMAGE_FILE_MISSING',
                'ملف صورة مصدر مفقود من التخزين؛ أوقف النسخ ولم يُنشأ شيء',
                'A source image file is missing from storage; duplicate aborted, nothing created');
            }
            if (role === 'original' && img.sha256
              && createHash('sha256').update(data).digest('hex') !== img.sha256) {
              throw conflict('IMAGE_FILE_CORRUPT',
                'بصمة صورة مصدر لا تطابق ملفها؛ أوقف النسخ ولم يُنشأ شيء',
                'A source image checksum does not match its file; duplicate aborted, nothing created');
            }
            files.push({ role, key: storageKey, data });
          }
          prepared.push({ source: img, files });
        }
        // نسخ الكائنات فعلياً بمفاتيح جديدة مستقلة: حذف صورة المصدر
        // أو النسخة لاحقاً لا يكسر الأخرى. لا EXIF (الملفات أُعيد
        // ترميزها مجرّدة عند الرفع) ولا روابط موقعة دائمة تُنسخ.
        const copiedFiles = new Map<string, Record<string, string>>();
        for (const item of prepared) {
          const base = randomUUID();
          const ext = item.files[0].key.split('.').pop() as string;
          const newKeys: Record<string, string> = {
            original: `products/${base}.${ext}`,
            thumb: `products/${base}_thumb.webp`,
            medium: `products/${base}_medium.webp`,
            large: `products/${base}_large.webp`,
          };
          for (const file of item.files) {
            await this.storage.put(newKeys[file.role], file.data);
            writtenKeys.push(newKeys[file.role]);
          }
          copiedFiles.set(item.source.id, newKeys);
        }

        const taken = new Set<string>();
        const newId = `prod-${randomUUID()}`;
        const sku = await this.uniqueSku(tx, source.sellerId, source.sku, taken);
        let slug = slugifyProduct(source.nameEn || sku);
        const slugTaken = await tx.product.findUnique({
          where: { slug }, select: { id: true },
        });
        if (slugTaken) slug = `${slug}-${newId.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`;
        const max = await tx.product.aggregate({ _max: { sortOrder: true } });
        await tx.product.create({
          data: {
            id: newId, slug, sku, categoryId: source.categoryId,
            sellerId: source.sellerId,
            nameAr: `${source.nameAr} (نسخة)`.slice(0, 120),
            nameEn: source.nameEn ? `${source.nameEn} (Copy)`.slice(0, 120) : '',
            descriptionAr: source.descriptionAr,
            descriptionEn: source.descriptionEn,
            priceYer: source.priceYer, currency: 'YER', status: 'draft',
            lowStockThreshold: source.lowStockThreshold,
            isDemo: source.isDemo, sortOrder: (max._max.sortOrder ?? -1) + 1,
            version: 0, createdAt: now, updatedAt: now,
          },
        });
        const variantIds: string[] = [];
        for (const [index, v] of source.variants.entries()) {
          const variantSku = await this.uniqueSku(tx, source.sellerId, v.sku, taken);
          const variantId = `var-${randomUUID()}`;
          variantIds.push(variantId);
          const stock = copyStock ? v.stock : 0;
          await tx.productVariant.create({
            data: {
              id: variantId, productId: newId, sellerId: source.sellerId,
              sku: variantSku, nameAr: v.nameAr, nameEn: v.nameEn,
              priceDeltaYer: v.priceDeltaYer, stock,
              lowStockThreshold: v.lowStockThreshold,
              attributes: v.attributes as Prisma.InputJsonValue,
              isActive: v.isActive, sortOrder: index,
              createdAt: now, updatedAt: now,
            },
          });
          if (stock > 0) {
            await tx.stockMovement.create({
              data: {
                id: `smov-${randomUUID()}`, productId: newId, variantId,
                sellerId: source.sellerId, type: 'adjust',
                quantityDelta: stock, stockBefore: 0, stockAfter: stock,
                referenceType: 'duplicate_product', referenceId: newId,
                reasonAr: `نسخ مخزون من المنتج ${source.sku}`,
                actorUserId: user.userId, actorRole: user.role,
                createdAt: now,
              },
            });
          }
        }
        if (source.tags.length > 0) {
          await tx.productTag.createMany({
            data: source.tags.map((t, i) => ({
              productId: newId, tag: t.tag, sortOrder: i,
            })),
          });
        }
        // صفوف صور النسخة بترتيب المصدر وalt وبيانات وصفية آمنة،
        // بملكية بائع المنتج وعزله، وملفات مستقلة للمرفوعة.
        let uploadedCopied = 0;
        let legacyCopied = 0;
        for (const [index, img] of readyImages.entries()) {
          const keys = copiedFiles.get(img.id);
          if (img.mimeType && keys) uploadedCopied++;
          else legacyCopied++;
          const newImageId = `img-${randomUUID()}`;
          await tx.productImage.create({
            data: {
              id: newImageId, productId: newId, sellerId: source.sellerId,
              status: 'ready',
              url: img.mimeType ? null : img.url,
              storageKey: keys ? keys.original : img.storageKey,
              thumbKey: keys ? keys.thumb : null,
              mediumKey: keys ? keys.medium : null,
              largeKey: keys ? keys.large : null,
              altAr: img.altAr, altEn: img.altEn, isDemo: img.isDemo,
              mimeType: img.mimeType, sizeBytes: img.sizeBytes,
              width: img.width, height: img.height, sha256: img.sha256,
              sortOrder: index, createdAt: now, updatedAt: now,
            },
          });
          await tx.productImageAuditLog.create({
            data: {
              id: `piaudit-${randomUUID()}`, imageId: newImageId,
              productId: newId, sellerId: source.sellerId,
              action: 'duplicated', actorUserId: user.userId,
              actorRole: user.role,
              reasonAr: `نُسخت بملفات مستقلة من صورة ${img.id} في المنتج ${source.sku}`,
              reasonEn: 'Copied with independent files from the source product image',
              at: now,
            },
          });
        }
        await tx.productAuditLog.createMany({
          data: [
            {
              id: `paudit-${randomUUID()}`, productId: newId,
              sellerId: source.sellerId, action: 'duplicated',
              actorUserId: user.userId, actorRole: user.role,
              reasonAr: `نسخة مسودة من ${source.sku} (${source.id})${copyStock ? ' مع نسخ المخزون' : ' بمخزون صفر'} وصور منسوخة ${uploadedCopied + legacyCopied}`,
              at: now,
            },
            {
              id: `paudit-${randomUUID()}`, productId: source.id,
              sellerId: source.sellerId, action: 'duplicated',
              actorUserId: user.userId, actorRole: user.role,
              reasonAr: `نُسخ إلى مسودة ${sku} (${newId})`,
              at: now,
            },
          ],
        });
        await applyStockAlertTransitions(tx, variantIds, `duplicate:${newId}`, now);
        const summary: Record<string, unknown> = {
          id: newId, sku, slug, status: 'draft', sellerId: source.sellerId,
          sourceProductId: source.id, copyStock,
          variantCount: variantIds.length,
          imagesCopied: uploadedCopied + legacyCopied,
          uploadedImagesCopied: uploadedCopied,
          legacyImagesCopied: legacyCopied,
          // توافق خلفي: لم تعد أي صورة مرفوعة تُتخطى.
          uploadedImagesSkipped: 0,
          imagesSkippedNotReady: skippedNotReady,
          alreadyApplied: false,
          noteAr: uploadedCopied > 0
            ? 'نُسخت الصور المرفوعة بملفات مستقلة؛ حذف صورة من المصدر أو النسخة لا يكسر الأخرى'
            : undefined,
          noteEn: uploadedCopied > 0
            ? 'Uploaded images were copied as independent files; deleting one side does not break the other'
            : undefined,
        };
        if (key) {
          await tx.productBulkOperation.create({
            data: {
              id: `bulk-${randomUUID()}`, actorUserId: user.userId,
              actorRole: user.role, sellerId: scopeSellerId,
              action: 'duplicate', idempotencyKey: key, requestHash,
              result: summary as Prisma.InputJsonValue,
            },
          });
        }
        return summary;
      }, TX);
    } catch (error) {
      // تعويض: حذف كائنات النسخة المكتوبة قبل فشل المعاملة/النسخ.
      await Promise.allSettled(writtenKeys.map((k) => this.storage.delete(k)));
      throw error;
    }
    await this.processOutboxInline();
    return result;
  }

  /** أرشفة/استعادة منتج واحد داخل معاملة قائمة (تستخدمها الجماعية). */
  private async archiveOrRestoreTx(
    tx: Prisma.TransactionClient,
    user: AuthPrincipal,
    product: {
      id: string; sellerId: string; status: string;
      suspendedBy: string | null; archivedAt: Date | null;
    },
    action: 'archive' | 'restore',
    reasonAr: string,
    now: Date,
  ): Promise<'done' | 'skipped'> {
    if (action === 'archive' && product.archivedAt) return 'skipped';
    if (action === 'restore' && !product.archivedAt) return 'skipped';
    const adminSuspended =
      product.status === 'suspended' && product.suspendedBy === 'admin';
    await tx.product.update({
      where: { id: product.id },
      data: action === 'archive'
        ? {
            archivedAt: now, archivedByUserId: user.userId,
            // الأرشفة تُخفي فوراً بفرض مسودة، وإيقاف الإدارة يبقى.
            ...(adminSuspended ? {} : { status: 'draft', suspendedBy: null }),
            version: { increment: 1 }, updatedAt: now,
          }
        : {
            archivedAt: null, archivedByUserId: null,
            ...(adminSuspended ? {} : { status: 'draft', suspendedBy: null }),
            version: { increment: 1 }, updatedAt: now,
          },
    });
    await tx.productAuditLog.create({
      data: {
        id: `paudit-${randomUUID()}`, productId: product.id,
        sellerId: product.sellerId,
        action: action === 'archive' ? 'archived' : 'restored',
        actorUserId: user.userId, actorRole: user.role,
        reasonAr: reasonAr || (action === 'archive' ? 'أرشفة منتج' : 'استعادة منتج من الأرشيف'),
        at: now,
      },
    });
    const variants = await tx.productVariant.findMany({
      where: { productId: product.id, deletedAt: null },
      select: { id: true },
    });
    await applyStockAlertTransitions(
      tx, variants.map((v) => v.id),
      `${action}:${product.id}:${now.getTime()}`, now);
    return 'done';
  }

  async archiveProduct(
    user: AuthPrincipal, productId: string, body: unknown,
    scopeSellerId: string | null, action: 'archive' | 'restore',
  ) {
    const input = isRecord(body) ? body : {};
    rejectUnknown(input, ['reasonAr', 'reasonEn']);
    const reasonAr = typeof input.reasonAr === 'string'
      ? input.reasonAr.trim().slice(0, 500) : '';
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product || product.deletedAt
        || (scopeSellerId && product.sellerId !== scopeSellerId)) {
        throw notFound('product');
      }
      if (scopeSellerId) await this.requireActiveSeller(tx, scopeSellerId);
      const outcome = await this.archiveOrRestoreTx(
        tx, user, product, action, reasonAr, now);
      const fresh = await tx.product.findUniqueOrThrow({ where: { id: productId } });
      return {
        id: fresh.id, sku: fresh.sku, status: fresh.status,
        archivedAt: fresh.archivedAt?.toISOString() ?? null,
        alreadyApplied: outcome === 'skipped',
      };
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  async bulkProducts(
    user: AuthPrincipal, body: unknown, scopeSellerId: string | null,
  ) {
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['action', 'productIds', 'reasonAr', 'reasonEn', 'idempotencyKey']);
    const action = body.action;
    if (action !== 'hide' && action !== 'archive' && action !== 'restore') {
      throw bad('INVALID_BULK_ACTION', 'الإجراء hide أو archive أو restore', 'Action must be hide, archive or restore');
    }
    if (!Array.isArray(body.productIds) || body.productIds.length === 0
      || body.productIds.length > 100
      || body.productIds.some((id) => typeof id !== 'string' || id.length > 128)) {
      throw bad('INVALID_PRODUCT_IDS', 'productIds قائمة 1..100 معرّفاً', 'productIds must list 1..100 ids');
    }
    const productIds = [...new Set(body.productIds as string[])];
    const reasonAr = typeof body.reasonAr === 'string'
      ? body.reasonAr.trim().slice(0, 500) : '';
    const key = optIdempotencyKey(body);
    const requestHash = sha256(JSON.stringify({
      action, productIds: [...productIds].sort(), scopeSellerId,
    }));
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'bulk:' + user.userId + ':' + key}))`;
        const existing = await tx.productBulkOperation.findUnique({
          where: {
            actorUserId_idempotencyKey: {
              actorUserId: user.userId, idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم بطلب مختلف', 'Idempotency key already used with a different request');
          }
          return { ...(existing.result as Record<string, unknown>), alreadyApplied: true };
        }
      }
      if (scopeSellerId) await this.requireActiveSeller(tx, scopeSellerId);
      const products = await tx.product.findMany({
        where: { id: { in: productIds } },
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      // عزل صارم وكل-أو-لا-شيء: منتج غير موجود/لغير البائع يوقف
      // العملية كلها قبل أي كتابة، فلا تنفيذ جزئي صامت.
      for (const id of productIds) {
        const p = byId.get(id);
        if (!p || p.deletedAt || (scopeSellerId && p.sellerId !== scopeSellerId)) {
          throw notFound('product');
        }
      }
      const items: Array<{ id: string; sku: string; outcome: string }> = [];
      for (const id of productIds) {
        const p = byId.get(id)!;
        if (action === 'hide') {
          if (p.archivedAt) {
            items.push({ id, sku: p.sku, outcome: 'skipped_archived' });
          } else if (p.status !== 'published') {
            items.push({ id, sku: p.sku, outcome: 'skipped_not_published' });
          } else {
            await tx.product.update({
              where: { id },
              data: {
                status: 'draft', suspendedBy: null,
                version: { increment: 1 }, updatedAt: now,
              },
            });
            await tx.productAuditLog.create({
              data: {
                id: `paudit-${randomUUID()}`, productId: id,
                sellerId: p.sellerId, action: 'bulk_hidden',
                actorUserId: user.userId, actorRole: user.role,
                reasonAr: reasonAr || 'إخفاء جماعي (إرجاع لمسودة)', at: now,
              },
            });
            items.push({ id, sku: p.sku, outcome: 'hidden' });
          }
        } else {
          const outcome = await this.archiveOrRestoreTx(
            tx, user, p, action, reasonAr, now);
          items.push({
            id, sku: p.sku,
            outcome: outcome === 'done'
              ? (action === 'archive' ? 'archived' : 'restored')
              : 'skipped',
          });
        }
      }
      const summary = {
        action, items,
        doneCount: items.filter((i) => !i.outcome.startsWith('skipped')).length,
        skippedCount: items.filter((i) => i.outcome.startsWith('skipped')).length,
        alreadyApplied: false,
      };
      await tx.productBulkOperation.create({
        data: {
          id: `bulk-${randomUUID()}`, actorUserId: user.userId,
          actorRole: user.role, sellerId: scopeSellerId, action,
          idempotencyKey: key ?? null, requestHash,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  /**
   * الدفعة 90: تعديل أسعار منتجات البائع جماعياً بنسبة
   * بنقاط أساس (percentBps بين -9000 و20000 بلا صفر).
   * القائم عملية جماعية إخفاء/أرشفة/استعادة فقط وتعديل
   * سعر منتج واحد؛ تعديل نسبة جماعي لم يكن موجوداً.
   * بائع وحده لمنتجاته (غيره/غير موجود يوقف الكل 404
   * بلا تنفيذ جزئي)، سبب عربي مطلوب، تقريب لأقرب ريال
   * (نصف لأعلى)، مؤرشف/موقوف إدارة يُتخطى صراحة،
   * وتقريب لا يغيّر السعر يُتخطى بلا أثر، وسعر جديد
   * خارج 1..مليار أو سعر فعّال لمتغير نشط غير موجب
   * يرفض العملية كلها 409 قبل أي كتابة. مفتاح عدم
   * تكرار اختياري يعيد النتيجة نفسها بلا نسبة ثانية
   * ومفتاح لطلب مختلف 409. أقفال منتج D70 مرتبة
   * تسلسل مع كتابات السعر/المخزون، وتنبيه مفضلة
   * بسعر أدنى نشط جديد وانخفاض قوائم محفوظة (62)
   * داخل معاملة التعديل نفسها للمنشور وحده، وتدقيق
   * bulk_price_adjusted لكل منتج بالسعرين والنسبة.
   */

  /**
   * الدفعة 91: تعديل مخزون متغيرات البائع جماعياً بدلتا
   * لكل متغير (1–100) بكل-أو-لا-شيء: متغير غير البائع أو
   * غير موجود يوقف الكل 404، ومخزون سالب أو تجاوز حد
   * المليون يرفض الكل 409 قبل أي كتابة. سبب عربي مطلوب
   * ومفتاح عدم تكرار اختياري يعيد النتيجة نفسها بلا دلتا
   * ثانية ومفتاح لطلب مختلف 409. حركة مخزون وتدقيق لكل
   * متغير، وتنبيه عودة مخزون مفضلة/قوائم عند انتقال
   * منشور 0 إلى موجب داخل المعاملة نفسها (آلية 53/61).
   * أقفال منتج مرتبة ثم أقفال صفوف متغيرات مرتبة ضد
   * التزامن والجمود، وفشل منتصف المعاملة rollback كامل.
   */
  async bulkStockAdjust(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['items', 'reasonAr', 'reasonEn', 'idempotencyKey']);
    if (!Array.isArray(body.items) || body.items.length === 0
      || body.items.length > 100) {
      throw bad('INVALID_ITEMS',
        'items قائمة 1..100 عنصراً', 'items must list 1..100 entries');
    }
    const items: Array<{ variantId: string; delta: number }> = [];
    const seen = new Set<string>();
    for (const raw of body.items as unknown[]) {
      if (!isRecord(raw)) {
        throw bad('INVALID_ITEMS', 'عنصر items غير صالح', 'Invalid items entry');
      }
      rejectUnknown(raw, ['variantId', 'delta']);
      const variantId = typeof raw.variantId === 'string'
        ? raw.variantId.trim() : '';
      if (!variantId || variantId.length > 128 || seen.has(variantId)) {
        throw bad('INVALID_ITEMS',
          'variantId مطلوب وفريد لكل عنصر',
          'variantId is required and unique per entry');
      }
      if (!Number.isInteger(raw.delta) || raw.delta === 0
        || Math.abs(raw.delta as number) > 1_000_000) {
        throw bad('INVALID_DELTA',
          'delta عدد صحيح غير صفر ضمن مليون',
          'delta must be a non-zero integer within one million');
      }
      seen.add(variantId);
      items.push({ variantId, delta: raw.delta as number });
    }
    const { reasonAr, reasonEn } = reqReason(body);
    const key = optIdempotencyKey(body);
    const requestHash = sha256(JSON.stringify({
      action: 'stock_adjust_bulk',
      items: [...items].sort((a, b) => a.variantId.localeCompare(b.variantId)),
      sellerId,
    }));
    const operationId = `bulk-stock-${randomUUID()}`;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'bulk:' + user.userId + ':' + key}))`;
        const existing = await tx.productBulkOperation.findUnique({
          where: {
            actorUserId_idempotencyKey: {
              actorUserId: user.userId, idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم بطلب مختلف',
              'Idempotency key already used with a different request');
          }
          return {
            ...(existing.result as Record<string, unknown>),
            alreadyApplied: true,
          };
        }
      }
      await this.requireActiveSeller(tx, sellerId);
      const peek = await tx.productVariant.findMany({
        where: { id: { in: items.map((i) => i.variantId) } },
        select: { id: true, productId: true, sellerId: true, deletedAt: true },
      });
      const peekById = new Map(peek.map((v) => [v.id, v]));
      for (const item of items) {
        const v = peekById.get(item.variantId);
        if (!v || v.deletedAt || v.sellerId !== sellerId) {
          throw notFound('variant');
        }
      }
      // لقطة انتقال المفضلة بأقفال منتج مرتبة قبل أقفال
      // صفوف المتغيرات (ترتيب موحد مع بقية مسارات الزيادة).
      const favoriteBefore = await captureFavoriteStockBefore(
        tx, [...new Set(peek.map((v) => v.productId))]);
      const locked = await tx.$queryRaw<Array<{
        id: string; product_id: string; seller_id: string;
        stock: number; sku: string; deleted_at: Date | null;
      }>>`
        SELECT "id", "product_id", "seller_id", "stock", "sku", "deleted_at"
        FROM "product_variants"
        WHERE "id" IN (${Prisma.join(items.map((i) => i.variantId))})
        ORDER BY "id" FOR UPDATE`;
      const lockedById = new Map(locked.map((v) => [v.id, v]));
      type Plan = {
        variantId: string; productId: string; sku: string;
        delta: number; stockBefore: number; stockAfter: number;
      };
      const plans: Plan[] = [];
      for (const item of items) {
        const v = lockedById.get(item.variantId);
        if (!v || v.deleted_at || v.seller_id !== sellerId) {
          throw notFound('variant');
        }
        const stockAfter = v.stock + item.delta;
        if (stockAfter < 0 || stockAfter > 1_000_000) {
          throw conflict('BULK_STOCK_OUT_OF_RANGE',
            `مخزون المتغير ${v.sku} الحالي ${v.stock} لا يقبل دلتا ${item.delta} (الناتج خارج 0..مليون)؛ لم يتغير أي متغير`,
            `Variant ${v.sku} stock ${v.stock} cannot take delta ${item.delta} (result outside 0..1,000,000); no variant was adjusted`);
        }
        plans.push({
          variantId: v.id, productId: v.product_id, sku: v.sku,
          delta: item.delta, stockBefore: v.stock, stockAfter,
        });
      }
      for (const plan of plans) {
        await tx.productVariant.update({
          where: { id: plan.variantId },
          data: { stock: plan.stockAfter, updatedAt: now },
        });
        await tx.stockMovement.create({
          data: {
            id: `smov-${randomUUID()}`, productId: plan.productId,
            variantId: plan.variantId, sellerId, type: 'manual_adjust',
            quantityDelta: plan.delta, stockBefore: plan.stockBefore,
            stockAfter: plan.stockAfter,
            referenceType: 'bulk_stock_adjust', referenceId: operationId,
            reasonAr, reasonEn: reasonEn || null,
            actorUserId: user.userId, actorRole: user.role, createdAt: now,
          },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`, productId: plan.productId,
            sellerId, action: 'bulk_stock_adjusted',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: `${reasonAr} — تعديل مخزون جماعي للمتغير ${plan.sku}: ${plan.stockBefore} إلى ${plan.stockAfter} (دلتا ${plan.delta})`,
            reasonEn: reasonEn
              ? `${reasonEn} — bulk stock adjust ${plan.sku}: ${plan.stockBefore} to ${plan.stockAfter} (delta ${plan.delta})`
              : `Bulk stock adjust ${plan.sku}: ${plan.stockBefore} to ${plan.stockAfter} (delta ${plan.delta})`,
            at: now,
          },
        });
      }
      for (const productId of [...new Set(plans.map((p) => p.productId))]) {
        await tx.product.update({
          where: { id: productId },
          data: { version: { increment: 1 }, updatedAt: now },
        });
      }
      await applyStockAlertTransitions(
        tx, plans.map((p) => p.variantId), operationId, now);
      await enqueueFavoriteBackInStockTransitions(
        tx, favoriteBefore, `bulk-stock-adjust:${operationId}`, now);
      const summary = {
        action: 'stock_adjust_bulk',
        items: plans.map((p) => ({
          variantId: p.variantId, productId: p.productId, sku: p.sku,
          delta: p.delta, stockBefore: p.stockBefore,
          stockAfter: p.stockAfter, outcome: 'adjusted',
        })),
        doneCount: plans.length, skippedCount: 0,
        alreadyApplied: false,
      };
      await tx.productBulkOperation.create({
        data: {
          id: operationId, actorUserId: user.userId,
          actorRole: user.role, sellerId,
          action: 'stock_adjust_bulk',
          idempotencyKey: key ?? null, requestHash,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  /**
   * الدفعة 97: تعيين مخزون متغيرات البائع جماعياً بقيمة
   * مطلقة لكل متغير. فحص الكود: تعديل متغير واحد
   * وتعديل جماعي بدلتا (91) وتعيين أسعار مطلق (96)
   * قائمة، وتعيين مخزون مطلق جماعي غائب. بائع وحده
   * لمتغيراته (غيره 404 يوقف الكل بلا تنفيذ جزئي)،
   * قيمة صحيحة 0..مليون وسبب عربي ومفتاح عدم تكرار
   * اختياري يعيد النتيجة نفسها بلا تعيين ثانٍ ومفتاح
   * لطلب مختلف 409، وبائع موقوف ممنوع. قيمة مطابقة
   * للحالية تُتخطى صراحة بلا حركة أو تدقيق، ولكل
   * متغير متغير حركة مخزون بدلتا محسوبة وتدقيق
   * bulk_stock_set، وتنبيه عودة مخزون مفضلة/قوائم
   * (53/61) داخل المعاملة نفسها بلا هاتف. أقفال
   * منتج/متغير بترتيب 91 نفسه ضد التزامن، وفشل
   * منتصف المعاملة rollback للمخزون والحركات
   * والتدقيق والتنبيهات.
   */
  async bulkStockSet(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['items', 'reasonAr', 'reasonEn', 'idempotencyKey']);
    if (!Array.isArray(body.items) || body.items.length === 0
      || body.items.length > 100) {
      throw bad('INVALID_ITEMS',
        'items قائمة 1..100 عنصراً', 'items must list 1..100 entries');
    }
    const items: Array<{ variantId: string; stock: number }> = [];
    const seen = new Set<string>();
    for (const raw of body.items as unknown[]) {
      if (!isRecord(raw)) {
        throw bad('INVALID_ITEMS', 'عنصر items غير صالح', 'Invalid items entry');
      }
      rejectUnknown(raw, ['variantId', 'stock']);
      const variantId = typeof raw.variantId === 'string'
        ? raw.variantId.trim() : '';
      if (!variantId || variantId.length > 128 || seen.has(variantId)) {
        throw bad('INVALID_ITEMS',
          'variantId مطلوب وفريد لكل عنصر',
          'variantId is required and unique per entry');
      }
      if (!Number.isInteger(raw.stock)
        || (raw.stock as number) < 0
        || (raw.stock as number) > 1_000_000) {
        throw bad('INVALID_STOCK',
          'stock عدد صحيح بين 0 ومليون',
          'stock must be an integer between 0 and 1,000,000');
      }
      seen.add(variantId);
      items.push({ variantId, stock: raw.stock as number });
    }
    const { reasonAr, reasonEn } = reqReason(body);
    const key = optIdempotencyKey(body);
    const requestHash = sha256(JSON.stringify({
      action: 'stock_set_absolute',
      items: [...items].sort((a, b) => a.variantId.localeCompare(b.variantId)),
      sellerId,
    }));
    const operationId = `bulk-stock-set-${randomUUID()}`;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'bulk:' + user.userId + ':' + key}))`;
        const existing = await tx.productBulkOperation.findUnique({
          where: {
            actorUserId_idempotencyKey: {
              actorUserId: user.userId, idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم بطلب مختلف',
              'Idempotency key already used with a different request');
          }
          return {
            ...(existing.result as Record<string, unknown>),
            alreadyApplied: true,
          };
        }
      }
      await this.requireActiveSeller(tx, sellerId);
      const peek = await tx.productVariant.findMany({
        where: { id: { in: items.map((i) => i.variantId) } },
        select: { id: true, productId: true, sellerId: true, deletedAt: true },
      });
      const peekById = new Map(peek.map((v) => [v.id, v]));
      for (const item of items) {
        const v = peekById.get(item.variantId);
        if (!v || v.deletedAt || v.sellerId !== sellerId) {
          throw notFound('variant');
        }
      }
      const favoriteBefore = await captureFavoriteStockBefore(
        tx, [...new Set(peek.map((v) => v.productId))]);
      const locked = await tx.$queryRaw<Array<{
        id: string; product_id: string; seller_id: string;
        stock: number; sku: string; deleted_at: Date | null;
      }>>`
        SELECT "id", "product_id", "seller_id", "stock", "sku", "deleted_at"
        FROM "product_variants"
        WHERE "id" IN (${Prisma.join(items.map((i) => i.variantId))})
        ORDER BY "id" FOR UPDATE`;
      const lockedById = new Map(locked.map((v) => [v.id, v]));
      type Plan = {
        variantId: string; productId: string; sku: string;
        stockBefore: number; stockAfter: number; outcome: string;
      };
      const plans: Plan[] = [];
      for (const item of items) {
        const v = lockedById.get(item.variantId);
        if (!v || v.deleted_at || v.seller_id !== sellerId) {
          throw notFound('variant');
        }
        plans.push({
          variantId: v.id, productId: v.product_id, sku: v.sku,
          stockBefore: v.stock, stockAfter: item.stock,
          outcome: item.stock === v.stock ? 'skipped_unchanged' : 'adjusted',
        });
      }
      const adjusted = plans.filter((p) => p.outcome === 'adjusted');
      for (const plan of adjusted) {
        await tx.productVariant.update({
          where: { id: plan.variantId },
          data: { stock: plan.stockAfter, updatedAt: now },
        });
        await tx.stockMovement.create({
          data: {
            id: `smov-${randomUUID()}`, productId: plan.productId,
            variantId: plan.variantId, sellerId, type: 'manual_adjust',
            quantityDelta: plan.stockAfter - plan.stockBefore,
            stockBefore: plan.stockBefore,
            stockAfter: plan.stockAfter,
            referenceType: 'bulk_stock_set', referenceId: operationId,
            reasonAr, reasonEn: reasonEn || null,
            actorUserId: user.userId, actorRole: user.role, createdAt: now,
          },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`, productId: plan.productId,
            sellerId, action: 'bulk_stock_set',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: `${reasonAr} — تعيين مخزون جماعي مطلق للمتغير ${plan.sku}: ${plan.stockBefore} إلى ${plan.stockAfter}`,
            reasonEn: reasonEn
              ? `${reasonEn} — bulk absolute stock set ${plan.sku}: ${plan.stockBefore} to ${plan.stockAfter}`
              : `Bulk absolute stock set ${plan.sku}: ${plan.stockBefore} to ${plan.stockAfter}`,
            at: now,
          },
        });
      }
      for (const productId of [...new Set(adjusted.map((p) => p.productId))]) {
        await tx.product.update({
          where: { id: productId },
          data: { version: { increment: 1 }, updatedAt: now },
        });
      }
      if (adjusted.length > 0) {
        await applyStockAlertTransitions(
          tx, adjusted.map((p) => p.variantId), operationId, now);
        await enqueueFavoriteBackInStockTransitions(
          tx, favoriteBefore, `bulk-stock-set:${operationId}`, now);
      }
      const summary = {
        action: 'stock_set_absolute',
        items: plans.map((p) => ({
          variantId: p.variantId, productId: p.productId, sku: p.sku,
          stockBefore: p.stockBefore, stockAfter: p.stockAfter,
          outcome: p.outcome,
        })),
        doneCount: adjusted.length,
        skippedCount: plans.length - adjusted.length,
        alreadyApplied: false,
      };
      await tx.productBulkOperation.create({
        data: {
          id: operationId, actorUserId: user.userId,
          actorRole: user.role, sellerId,
          action: 'stock_set_absolute',
          idempotencyKey: key ?? null, requestHash,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }


  /**
   * الدفعة 102: تعيين حد تنبيه المخزون المنخفض
   * لمتغيرات البائع جماعياً. فحص الكود: حد متغير
   * واحد (21) وتعديلات مخزون/أسعار جماعية قائمة،
   * وتعيين حد جماعي غائب. بائع وحده لمتغيراته
   * (غيره 404 يوقف الكل بلا تنفيذ جزئي)، قيمة
   * صحيحة 0..100000 أو null لوراثة حد المنتج لكل
   * متغير وسبب عربي ومفتاح عدم تكرار اختياري يعيد
   * النتيجة نفسها بلا تعيين ثانٍ ومفتاح لطلب مختلف
   * 409، وبائع موقوف ممنوع. قيمة مطابقة للحالية
   * (بما فيها null) تُتخطى صراحة بلا تدقيق، ولكل
   * متغير متغير تدقيق bulk_variant_threshold_set
   * بالقبل/البعد والسبب وإعادة تقييم تنبيهات
   * المخزون داخل المعاملة نفسها بلا حركة مخزون
   * وبلا هاتف. أقفال متغيرات مرتبة ضد التزامن،
   * وفشل منتصف المعاملة rollback للحدود والتدقيق
   * والتنبيهات.
   */
  async bulkThresholdSet(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['items', 'reasonAr', 'reasonEn', 'idempotencyKey']);
    if (!Array.isArray(body.items) || body.items.length === 0
      || body.items.length > 100) {
      throw bad('INVALID_ITEMS',
        'items قائمة 1..100 عنصراً', 'items must list 1..100 entries');
    }
    const items: Array<{
      variantId: string; lowStockThreshold: number | null;
    }> = [];
    const seen = new Set<string>();
    for (const raw of body.items as unknown[]) {
      if (!isRecord(raw)) {
        throw bad('INVALID_ITEMS', 'عنصر items غير صالح', 'Invalid items entry');
      }
      rejectUnknown(raw, ['variantId', 'lowStockThreshold']);
      const variantId = typeof raw.variantId === 'string'
        ? raw.variantId.trim() : '';
      if (!variantId || variantId.length > 128 || seen.has(variantId)) {
        throw bad('INVALID_ITEMS',
          'variantId مطلوب وفريد لكل عنصر',
          'variantId is required and unique per entry');
      }
      const value = raw.lowStockThreshold;
      if (value !== null && (!Number.isInteger(value)
        || (value as number) < 0 || (value as number) > 100_000)) {
        throw bad('INVALID_LOW_STOCK_THRESHOLD',
          'حد المتغير عدد صحيح غير سالب أو null للوراثة من المنتج',
          'Variant threshold must be a non-negative integer or null to inherit');
      }
      seen.add(variantId);
      items.push({ variantId, lowStockThreshold: value as number | null });
    }
    const { reasonAr, reasonEn } = reqReason(body);
    const key = optIdempotencyKey(body);
    const requestHash = sha256(JSON.stringify({
      action: 'threshold_set_bulk',
      items: [...items].sort((a, b) => a.variantId.localeCompare(b.variantId)),
      sellerId,
    }));
    const operationId = `bulk-threshold-set-${randomUUID()}`;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'bulk:' + user.userId + ':' + key}))`;
        const existing = await tx.productBulkOperation.findUnique({
          where: {
            actorUserId_idempotencyKey: {
              actorUserId: user.userId, idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم بطلب مختلف',
              'Idempotency key already used with a different request');
          }
          return {
            ...(existing.result as Record<string, unknown>),
            alreadyApplied: true,
          };
        }
      }
      await this.requireActiveSeller(tx, sellerId);
      const locked = await tx.$queryRaw<Array<{
        id: string; product_id: string; seller_id: string;
        sku: string; stock: number;
        low_stock_threshold: number | null;
        deleted_at: Date | null;
      }>>`
        SELECT "id", "product_id", "seller_id", "sku", "stock",
               "low_stock_threshold", "deleted_at"
        FROM "product_variants"
        WHERE "id" IN (${Prisma.join(items.map((i) => i.variantId))})
        ORDER BY "id" FOR UPDATE`;
      const lockedById = new Map(locked.map((v) => [v.id, v]));
      type Plan = {
        variantId: string; productId: string; sku: string;
        thresholdBefore: number | null;
        thresholdAfter: number | null; outcome: string;
      };
      const plans: Plan[] = [];
      for (const item of items) {
        const v = lockedById.get(item.variantId);
        if (!v || v.deleted_at || v.seller_id !== sellerId) {
          throw notFound('variant');
        }
        plans.push({
          variantId: v.id, productId: v.product_id, sku: v.sku,
          thresholdBefore: v.low_stock_threshold,
          thresholdAfter: item.lowStockThreshold,
          outcome: item.lowStockThreshold === v.low_stock_threshold
            ? 'skipped_unchanged' : 'adjusted',
        });
      }
      const adjusted = plans.filter((plan) => plan.outcome === 'adjusted');
      const label = (value: number | null) =>
        value === null ? 'وراثة حد المنتج' : String(value);
      const labelEn = (value: number | null) =>
        value === null ? 'inherit product threshold' : String(value);
      for (const plan of adjusted) {
        await tx.productVariant.update({
          where: { id: plan.variantId },
          data: { lowStockThreshold: plan.thresholdAfter, updatedAt: now },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`, productId: plan.productId,
            sellerId, action: 'bulk_variant_threshold_set',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: `${reasonAr} — تعيين حد تنبيه جماعي للمتغير ${plan.sku}: ${label(plan.thresholdBefore)} إلى ${label(plan.thresholdAfter)}`,
            reasonEn: reasonEn
              ? `${reasonEn} — bulk threshold set ${plan.sku}: ${labelEn(plan.thresholdBefore)} to ${labelEn(plan.thresholdAfter)}`
              : `Bulk threshold set ${plan.sku}: ${labelEn(plan.thresholdBefore)} to ${labelEn(plan.thresholdAfter)}`,
            at: now,
          },
        });
      }
      if (adjusted.length > 0) {
        await applyStockAlertTransitions(
          tx, adjusted.map((plan) => plan.variantId), operationId, now);
      }
      const summary = {
        action: 'threshold_set_bulk',
        items: plans.map((plan) => ({
          variantId: plan.variantId, productId: plan.productId,
          sku: plan.sku,
          thresholdBefore: plan.thresholdBefore,
          thresholdAfter: plan.thresholdAfter,
          outcome: plan.outcome,
        })),
        doneCount: adjusted.length,
        skippedCount: plans.length - adjusted.length,
        alreadyApplied: false,
      };
      await tx.productBulkOperation.create({
        data: {
          id: operationId, actorUserId: user.userId,
          actorRole: user.role, sellerId,
          action: 'threshold_set_bulk',
          idempotencyKey: key ?? null, requestHash,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  async bulkPriceAdjust(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, [
      'productIds', 'percentBps', 'reasonAr', 'reasonEn', 'idempotencyKey',
    ]);
    if (!Array.isArray(body.productIds) || body.productIds.length === 0
      || body.productIds.length > 100
      || body.productIds.some((id) => typeof id !== 'string'
        || !id.trim() || id.length > 128)) {
      throw bad('INVALID_PRODUCT_IDS',
        'productIds قائمة 1..100 معرّفاً',
        'productIds must list 1..100 ids');
    }
    const productIds = [...new Set(
      (body.productIds as string[]).map((id) => id.trim()))];
    const percentBps = body.percentBps;
    if (!Number.isInteger(percentBps) || percentBps === 0
      || (percentBps as number) < -9000
      || (percentBps as number) > 20000) {
      throw bad('INVALID_PERCENT_BPS',
        'percentBps عدد صحيح بين -9000 و20000 بلا صفر',
        'percentBps must be a non-zero integer between -9000 and 20000');
    }
    const { reasonAr, reasonEn } = reqReason(body);
    const key = optIdempotencyKey(body);
    const requestHash = sha256(JSON.stringify({
      action: 'price_adjust_percent',
      productIds: [...productIds].sort(), percentBps, sellerId,
    }));
    const operationId = `bulk-price-${randomUUID()}`;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'bulk:' + user.userId + ':' + key}))`;
        const existing = await tx.productBulkOperation.findUnique({
          where: {
            actorUserId_idempotencyKey: {
              actorUserId: user.userId, idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم بطلب مختلف',
              'Idempotency key already used with a different request');
          }
          return {
            ...(existing.result as Record<string, unknown>),
            alreadyApplied: true,
          };
        }
      }
      await this.requireActiveSeller(tx, sellerId);
      for (const id of [...productIds].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorite-stock:' + id}))`;
      }
      const products = await tx.product.findMany({
        where: { id: { in: productIds } },
        include: {
          variants: {
            where: { deletedAt: null, isActive: true },
            select: { id: true, priceDeltaYer: true },
          },
        },
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      for (const id of productIds) {
        const p = byId.get(id);
        if (!p || p.deletedAt || p.sellerId !== sellerId) {
          throw notFound('product');
        }
      }
      type Plan = {
        id: string; sku: string; outcome: string;
        oldPriceYer: number; newPriceYer: number;
        oldMinYer: number | null; newMinYer: number | null;
        published: boolean; nameAr: string;
      };
      const plans: Plan[] = [];
      for (const id of productIds) {
        const p = byId.get(id)!;
        const newPriceYer = Math.floor(
          (p.priceYer * (10000 + (percentBps as number)) + 5000) / 10000);
        const oldMinYer = p.variants.length
          ? Math.min(...p.variants.map((v) => p.priceYer + v.priceDeltaYer))
          : null;
        const newMinYer = p.variants.length
          ? Math.min(...p.variants.map((v) => newPriceYer + v.priceDeltaYer))
          : null;
        const base: Plan = {
          id, sku: p.sku, outcome: 'adjusted',
          oldPriceYer: p.priceYer, newPriceYer,
          oldMinYer, newMinYer,
          published: p.status === 'published', nameAr: p.nameAr,
        };
        if (p.archivedAt) {
          plans.push({ ...base, outcome: 'skipped_archived',
            newPriceYer: p.priceYer, newMinYer: oldMinYer });
          continue;
        }
        if (p.status === 'suspended' && p.suspendedBy === 'admin') {
          plans.push({ ...base, outcome: 'skipped_admin_suspended',
            newPriceYer: p.priceYer, newMinYer: oldMinYer });
          continue;
        }
        if (newPriceYer === p.priceYer) {
          plans.push({ ...base, outcome: 'skipped_unchanged_rounding' });
          continue;
        }
        if (newPriceYer < 1 || newPriceYer > 1_000_000_000
          || p.variants.some((v) => newPriceYer + v.priceDeltaYer <= 0)) {
          throw conflict('BULK_PRICE_OUT_OF_RANGE',
            `السعر الجديد للمنتج ${p.sku} خارج النطاق المسموح؛ لم يُعدَّل أي منتج`,
            `New price for product ${p.sku} is out of range; no product was adjusted`);
        }
        plans.push(base);
      }
      for (const plan of plans) {
        if (plan.outcome !== 'adjusted') continue;
        await tx.product.update({
          where: { id: plan.id },
          data: {
            priceYer: plan.newPriceYer,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`, productId: plan.id,
            sellerId, action: 'bulk_price_adjusted',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: `${reasonAr} — تعديل جماعي ${percentBps} نقطة أساس: ${plan.oldPriceYer} إلى ${plan.newPriceYer} ريال`,
            reasonEn: reasonEn
              ? `${reasonEn} — bulk adjust ${percentBps} bps: ${plan.oldPriceYer} to ${plan.newPriceYer} YER`
              : `Bulk adjust ${percentBps} bps: ${plan.oldPriceYer} to ${plan.newPriceYer} YER`,
            at: now,
          },
        });
        if (plan.published && plan.oldMinYer !== null
          && plan.newMinYer !== null && plan.oldMinYer !== plan.newMinYer) {
          await enqueueFavoriteAlerts(tx, {
            productId: plan.id, productNameAr: plan.nameAr,
            type: 'favorite_price_changed',
            titleAr: `تغيّر سعر «${plan.nameAr}» في مفضلتك إلى ${plan.newMinYer} ر.ي`,
            titleEn: `Price changed for a favorite product to ${plan.newMinYer} YER`,
            operationId, now,
          });
        }
      }
      const adjustedIds = plans
        .filter((p) => p.outcome === 'adjusted').map((p) => p.id);
      if (adjustedIds.length > 0) {
        await evaluateSavedListPriceDrops(tx, adjustedIds, operationId, now);
      }
      const items = plans.map((p) => ({
        id: p.id, sku: p.sku, outcome: p.outcome,
        oldPriceYer: p.oldPriceYer, newPriceYer: p.newPriceYer,
      }));
      const summary = {
        action: 'price_adjust_percent', percentBps, items,
        doneCount: items.filter((i) => i.outcome === 'adjusted').length,
        skippedCount: items.filter((i) => i.outcome !== 'adjusted').length,
        alreadyApplied: false,
      };
      await tx.productBulkOperation.create({
        data: {
          id: operationId, actorUserId: user.userId,
          actorRole: user.role, sellerId,
          action: 'price_adjust_percent',
          idempotencyKey: key ?? null, requestHash,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }


  /**
   * الدفعة 96: تعيين أسعار منتجات البائع جماعياً
   * بقيمة مطلقة لكل منتج (items 1–100 عنصراً
   * {productId, priceYer} فريد المنتج، سعر صحيح
   * 1..مليار). فحص الكود: تعديل سعر واحد وتعديل
   * جماعي بنسبة (90) قائمان، وتعيين مطلق جماعي
   * غائب (حدّ صريح في تقرير 91). بائع وحده
   * لمنتجاته (غيره/غير موجود يوقف الكل 404 بلا
   * تنفيذ جزئي)، سبب عربي مطلوب ومفتاح عدم تكرار
   * اختياري يعيد النتيجة نفسها بلا تعيين ثانٍ
   * ومفتاح لطلب مختلف 409، وبائع موقوف ممنوع.
   * مؤرشف/موقوف إدارة/سعر مطابق يُتخطى صراحة،
   * وسعر فعّال لمتغير نشط غير موجب يرفض الكل 409
   * قبل أي كتابة. أقفال منتج D70 مرتبة، وتنبيه
   * مفضلة بسعر أدنى نشط جديد وانخفاض قوائم (62)
   * للمنشور داخل المعاملة نفسها، وتدقيق
   * bulk_price_set لكل منتج بالسعرين والسبب.
   */
  async bulkPriceSet(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['items', 'reasonAr', 'reasonEn', 'idempotencyKey']);
    if (!Array.isArray(body.items) || body.items.length === 0
      || body.items.length > 100) {
      throw bad('INVALID_ITEMS',
        'items قائمة 1..100 عنصراً', 'items must list 1..100 entries');
    }
    const items: Array<{ productId: string; priceYer: number }> = [];
    const seen = new Set<string>();
    for (const raw of body.items as unknown[]) {
      if (!isRecord(raw)) {
        throw bad('INVALID_ITEMS', 'عنصر items غير صالح', 'Invalid items entry');
      }
      rejectUnknown(raw, ['productId', 'priceYer']);
      const productId = typeof raw.productId === 'string'
        ? raw.productId.trim() : '';
      if (!productId || productId.length > 128 || seen.has(productId)) {
        throw bad('INVALID_ITEMS',
          'productId مطلوب وفريد لكل عنصر',
          'productId is required and unique per entry');
      }
      if (!Number.isInteger(raw.priceYer)
        || (raw.priceYer as number) < 1
        || (raw.priceYer as number) > 1_000_000_000) {
        throw bad('INVALID_PRICE',
          'priceYer عدد صحيح بين 1 ومليار',
          'priceYer must be an integer between 1 and 1,000,000,000');
      }
      seen.add(productId);
      items.push({ productId, priceYer: raw.priceYer as number });
    }
    const { reasonAr, reasonEn } = reqReason(body);
    const key = optIdempotencyKey(body);
    const requestHash = sha256(JSON.stringify({
      action: 'price_set_absolute',
      items: [...items].sort((a, b) =>
        a.productId.localeCompare(b.productId)),
      sellerId,
    }));
    const operationId = `bulk-price-set-${randomUUID()}`;
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'bulk:' + user.userId + ':' + key}))`;
        const existing = await tx.productBulkOperation.findUnique({
          where: {
            actorUserId_idempotencyKey: {
              actorUserId: user.userId, idempotencyKey: key,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw conflict('IDEMPOTENCY_CONFLICT',
              'مفتاح عدم التكرار مستخدم بطلب مختلف',
              'Idempotency key already used with a different request');
          }
          return {
            ...(existing.result as Record<string, unknown>),
            alreadyApplied: true,
          };
        }
      }
      await this.requireActiveSeller(tx, sellerId);
      for (const item of [...items].sort((a, b) =>
        a.productId.localeCompare(b.productId))) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorite-stock:' + item.productId}))`;
      }
      const products = await tx.product.findMany({
        where: { id: { in: items.map((i) => i.productId) } },
        include: {
          variants: {
            where: { deletedAt: null, isActive: true },
            select: { id: true, priceDeltaYer: true },
          },
        },
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      for (const item of items) {
        const p = byId.get(item.productId);
        if (!p || p.deletedAt || p.sellerId !== sellerId) {
          throw notFound('product');
        }
      }
      type Plan = {
        id: string; sku: string; outcome: string;
        oldPriceYer: number; newPriceYer: number;
        oldMinYer: number | null; newMinYer: number | null;
        published: boolean; nameAr: string;
      };
      const plans: Plan[] = [];
      for (const item of items) {
        const p = byId.get(item.productId)!;
        const oldMinYer = p.variants.length
          ? Math.min(...p.variants.map((v) => p.priceYer + v.priceDeltaYer))
          : null;
        const newMinYer = p.variants.length
          ? Math.min(...p.variants.map(
              (v) => item.priceYer + v.priceDeltaYer))
          : null;
        const base: Plan = {
          id: item.productId, sku: p.sku, outcome: 'adjusted',
          oldPriceYer: p.priceYer, newPriceYer: item.priceYer,
          oldMinYer, newMinYer,
          published: p.status === 'published', nameAr: p.nameAr,
        };
        if (p.archivedAt) {
          plans.push({ ...base, outcome: 'skipped_archived',
            newPriceYer: p.priceYer, newMinYer: oldMinYer });
          continue;
        }
        if (p.status === 'suspended' && p.suspendedBy === 'admin') {
          plans.push({ ...base, outcome: 'skipped_admin_suspended',
            newPriceYer: p.priceYer, newMinYer: oldMinYer });
          continue;
        }
        if (item.priceYer === p.priceYer) {
          plans.push({ ...base, outcome: 'skipped_unchanged' });
          continue;
        }
        if (p.variants.some(
          (v) => item.priceYer + v.priceDeltaYer <= 0)) {
          throw conflict('BULK_PRICE_OUT_OF_RANGE',
            `السعر الجديد للمنتج ${p.sku} يجعل سعر متغير نشط غير موجب؛ لم يُعدَّل أي منتج`,
            `New price for product ${p.sku} makes an active variant price non-positive; no product was adjusted`);
        }
        plans.push(base);
      }
      for (const plan of plans) {
        if (plan.outcome !== 'adjusted') continue;
        await tx.product.update({
          where: { id: plan.id },
          data: {
            priceYer: plan.newPriceYer,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`, productId: plan.id,
            sellerId, action: 'bulk_price_set',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: `${reasonAr} — تعيين سعر جماعي مطلق: ${plan.oldPriceYer} إلى ${plan.newPriceYer} ريال`,
            reasonEn: reasonEn
              ? `${reasonEn} — bulk absolute price set: ${plan.oldPriceYer} to ${plan.newPriceYer} YER`
              : `Bulk absolute price set: ${plan.oldPriceYer} to ${plan.newPriceYer} YER`,
            at: now,
          },
        });
        if (plan.published && plan.oldMinYer !== null
          && plan.newMinYer !== null && plan.oldMinYer !== plan.newMinYer) {
          await enqueueFavoriteAlerts(tx, {
            productId: plan.id, productNameAr: plan.nameAr,
            type: 'favorite_price_changed',
            titleAr: `تغيّر سعر «${plan.nameAr}» في مفضلتك إلى ${plan.newMinYer} ر.ي`,
            titleEn: `Price changed for a favorite product to ${plan.newMinYer} YER`,
            operationId, now,
          });
        }
      }
      const adjustedIds = plans
        .filter((p) => p.outcome === 'adjusted').map((p) => p.id);
      if (adjustedIds.length > 0) {
        await evaluateSavedListPriceDrops(tx, adjustedIds, operationId, now);
      }
      const resultItems = plans.map((p) => ({
        id: p.id, sku: p.sku, outcome: p.outcome,
        oldPriceYer: p.oldPriceYer, newPriceYer: p.newPriceYer,
      }));
      const summary = {
        action: 'price_set_absolute', items: resultItems,
        doneCount: resultItems.filter(
          (i) => i.outcome === 'adjusted').length,
        skippedCount: resultItems.filter(
          (i) => i.outcome !== 'adjusted').length,
        alreadyApplied: false,
      };
      await tx.productBulkOperation.create({
        data: {
          id: operationId, actorUserId: user.userId,
          actorRole: user.role, sellerId,
          action: 'price_set_absolute',
          idempotencyKey: key ?? null, requestHash,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }

  // ---------- استيراد وتصدير CSV ----------

  async exportCsv(sellerId: string | null): Promise<string> {
    const products = await this.prisma.product.findMany({
      where: {
        deletedAt: null,
        ...(sellerId ? { sellerId } : {}),
      },
      include: {
        variants: {
          where: { deletedAt: null },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
        tags: { orderBy: { sortOrder: 'asc' } },
      },
      orderBy: [{ sellerId: 'asc' }, { sku: 'asc' }],
      take: 5000,
    });
    const rows: Array<Record<string, unknown>> = [];
    for (const p of products) {
      const variants = p.variants.length > 0 ? p.variants : [null];
      for (const v of variants) {
        rows.push({
          product_sku: p.sku, product_name_ar: p.nameAr,
          product_name_en: p.nameEn, category_id: p.categoryId,
          description_ar: p.descriptionAr, description_en: p.descriptionEn,
          price_yer: p.priceYer, status: p.status,
          archived: p.archivedAt ? 'true' : 'false',
          low_stock_threshold: p.lowStockThreshold,
          tags: p.tags.map((t) => t.tag).join('|'),
          variant_sku: v?.sku ?? '', variant_name_ar: v?.nameAr ?? '',
          variant_name_en: v?.nameEn ?? '',
          price_delta_yer: v?.priceDeltaYer ?? '',
          stock: v?.stock ?? '',
          variant_low_stock_threshold: v?.lowStockThreshold ?? '',
          effective_low_stock_threshold:
            v ? (v.lowStockThreshold ?? p.lowStockThreshold) : '',
          is_active: v ? String(v.isActive) : '',
          attributes: v
            ? Object.entries((v.attributes ?? {}) as Record<string, string>)
                .map(([k, val]) => `${k}=${val}`).join(';')
            : '',
          seller_id: p.sellerId, is_demo: String(p.isDemo),
        });
        if (rows.length >= 5000) break;
      }
      if (rows.length >= 5000) break;
    }
    return toCsv([...EXPORT_HEADERS], rows);
  }

  private parseImportInt(
    raw: string, field: string, line: number,
    errors: ImportRowError[], min: number, max: number,
  ): number | undefined {
    if (!/^-?\d+$/.test(raw)) {
      errors.push({ line, field, messageAr: `${field} يجب أن يكون عدداً صحيحاً` });
      return undefined;
    }
    const n = Number(raw);
    if (n < min || n > max) {
      errors.push({ line, field, messageAr: `${field} خارج النطاق ${min}..${max}` });
      return undefined;
    }
    return n;
  }

  /** تحقق كامل بلا كتابة؛ يعيد المنتجات المجمعة وأخطاء كل صف. */
  private async validateImport(
    db: Prisma.TransactionClient | PrismaService,
    sellerId: string,
    csvText: string,
  ): Promise<{
    products: ImportProduct[]; errors: ImportRowError[]; rowCount: number;
  }> {
    let parsed;
    try {
      parsed = parseCsv(csvText);
    } catch (e) {
      throw bad('INVALID_CSV', e instanceof Error ? e.message : 'CSV غير صالح', 'Invalid CSV');
    }
    const errors: ImportRowError[] = [];
    for (const h of IMPORT_REQUIRED) {
      if (!parsed.headers.includes(h)) {
        errors.push({ line: 1, field: h, messageAr: `عمود مطلوب مفقود: ${h}` });
      }
    }
    for (const h of parsed.headers) {
      if (!IMPORT_REQUIRED.includes(h) && !IMPORT_OPTIONAL.includes(h)) {
        errors.push({ line: 1, field: h, messageAr: `عمود غير معروف: ${h}` });
      }
    }
    if (parsed.rows.length === 0) {
      errors.push({ line: 1, field: 'csv', messageAr: 'لا صفوف بيانات في CSV' });
    }
    if (errors.length > 0) return { products: [], errors, rowCount: parsed.rows.length };

    // أعمدة اختيارية غائبة تُعامل فارغة لا تنهار المعاينة.
    for (const row of parsed.rows) {
      for (const h of [...IMPORT_REQUIRED, ...IMPORT_OPTIONAL]) {
        if (row.cells[h] === undefined) row.cells[h] = '';
      }
    }
    const categories = new Set(
      (await db.category.findMany({ select: { id: true } })).map((c) => c.id));
    const bySku = new Map<string, ImportProduct>();
    const variantSkuOwner = new Map<string, string>();
    for (const { line, cells } of parsed.rows) {
      const err = (field: string, messageAr: string) =>
        errors.push({ line, field, messageAr });
      if (cells.__extra_cells) err('csv', 'خلايا زائدة عن الترويسة في هذا الصف');
      // حقن صيغ في الاستيراد: نص يبدأ بصيغة يُرفض صراحة لا يُخزَّن.
      for (const [field, value] of Object.entries(cells)) {
        if (/^\s*[=+\-@]/.test(value) && !/^-?\d+$/.test(value)) {
          err(field, `${field} يبدأ بحرف صيغة (= + - @) وهو مرفوض أمنياً`);
        }
      }
      const productSku = cells.product_sku;
      const variantSku = cells.variant_sku;
      if (!SKU_PATTERN.test(productSku)) err('product_sku', 'SKU المنتج غير صالح');
      if (!SKU_PATTERN.test(variantSku)) err('variant_sku', 'SKU المتغير غير صالح');
      if (cells.seller_id && cells.seller_id !== sellerId) {
        err('seller_id', 'seller_id لا يطابق متجرك؛ الاستيراد لمتجرك فقط');
      }
      if (cells.archived && cells.archived !== 'false') {
        err('archived', 'لا استيراد لمنتج مؤرشف؛ استعده أولاً ثم استورد');
      }
      const nameAr = cells.product_name_ar;
      if (nameAr.length < 2 || nameAr.length > 120 || !ARABIC.test(nameAr)) {
        err('product_name_ar', 'اسم المنتج العربي مطلوب وبحروف عربية');
      }
      const variantNameAr = cells.variant_name_ar;
      if (variantNameAr.length < 2 || variantNameAr.length > 120
        || !ARABIC.test(variantNameAr)) {
        err('variant_name_ar', 'اسم المتغير العربي مطلوب وبحروف عربية');
      }
      if (!categories.has(cells.category_id)) {
        err('category_id', `التصنيف غير موجود: ${cells.category_id}`);
      }
      const priceYer = this.parseImportInt(
        cells.price_yer, 'price_yer', line, errors, 1, 1_000_000_000);
      const stock = this.parseImportInt(
        cells.stock, 'stock', line, errors, 0, 1_000_000);
      const priceDeltaYer = cells.price_delta_yer === ''
        ? 0
        : this.parseImportInt(cells.price_delta_yer, 'price_delta_yer', line, errors,
            -1_000_000_000, 1_000_000_000);
      if (priceYer !== undefined && priceDeltaYer !== undefined
        && priceYer + priceDeltaYer <= 0) {
        err('price_delta_yer', 'سعر وحدة المتغير يجب أن يكون موجباً');
      }
      let status: ImportProduct['status'];
      if (cells.status) {
        if (cells.status === 'draft' || cells.status === 'published') {
          status = cells.status;
        } else {
          err('status', 'status يجب أن تكون draft أو published');
        }
      }
      const lowStockThreshold = cells.low_stock_threshold === ''
        ? undefined
        : this.parseImportInt(cells.low_stock_threshold, 'low_stock_threshold',
            line, errors, 0, 100_000);
      const variantThreshold = cells.variant_low_stock_threshold === ''
        ? undefined
        : this.parseImportInt(cells.variant_low_stock_threshold,
            'variant_low_stock_threshold', line, errors, 0, 100_000);
      let isActive = true;
      if (cells.is_active) {
        if (['true', '1'].includes(cells.is_active.toLowerCase())) isActive = true;
        else if (['false', '0'].includes(cells.is_active.toLowerCase())) isActive = false;
        else err('is_active', 'is_active يجب أن تكون true أو false');
      }
      const attributes: Record<string, string> = {};
      if (cells.attributes) {
        for (const pair of cells.attributes.split(';')) {
          const idx = pair.indexOf('=');
          if (idx < 1) { err('attributes', 'attributes بصيغة مفتاح=قيمة مفصولة بـ ;'); break; }
          const k = pair.slice(0, idx).trim();
          const v = pair.slice(idx + 1).trim();
          if (!k || !v || k.length > 40 || v.length > 60) {
            err('attributes', 'خاصية متغير غير صالحة'); break;
          }
          attributes[k] = v;
        }
        if (Object.keys(attributes).length > 10) err('attributes', 'خصائص أكثر من 10');
      }
      const tags = cells.tags === ''
        ? undefined
        : [...new Set(cells.tags.split('|').map((t) => t.trim()).filter(Boolean))];
      if (tags && (tags.length > 20 || tags.some((t) => t.length > 40))) {
        err('tags', 'وسوم غير صالحة (حد 20 وسماً، 40 حرفاً للوسم)');
      }
      for (const [field, max] of [
        ['product_name_en', 120], ['variant_name_en', 120],
        ['description_ar', 2000], ['description_en', 2000],
      ] as const) {
        if (cells[field].length > max) err(field, `${field} أطول من ${max}`);
      }
      const variantKey = variantSku.toLowerCase();
      const owner = variantSkuOwner.get(variantKey);
      if (owner && owner !== productSku.toLowerCase()) {
        err('variant_sku', 'SKU المتغير مكرر لمنتجين في الملف');
      } else if (owner) {
        err('variant_sku', 'SKU المتغير مكرر في الملف');
      }
      variantSkuOwner.set(variantKey, productSku.toLowerCase());

      const productKey = productSku.toLowerCase();
      let product = bySku.get(productKey);
      const fields = {
        sku: productSku, nameAr, nameEn: cells.product_name_en,
        categoryId: cells.category_id,
        descriptionAr: cells.description_ar,
        descriptionEn: cells.description_en,
        priceYer: priceYer ?? 0, status, lowStockThreshold, tags,
      };
      if (!product) {
        product = { ...fields, variants: [], firstLine: line };
        bySku.set(productKey, product);
      } else {
        // حقول المنتج يجب أن تتطابق في كل صفوفه وإلا خطأ صف صريح.
        const same = product.nameAr === fields.nameAr
          && product.nameEn === fields.nameEn
          && product.categoryId === fields.categoryId
          && product.descriptionAr === fields.descriptionAr
          && product.descriptionEn === fields.descriptionEn
          && product.priceYer === fields.priceYer
          && product.status === fields.status
          && product.lowStockThreshold === fields.lowStockThreshold
          && JSON.stringify(product.tags ?? null) === JSON.stringify(fields.tags ?? null);
        if (!same) err('product_sku', 'حقول المنتج مختلفة بين صفوف SKU نفسه');
      }
      product.variants.push({
        line, sku: variantSku, nameAr: variantNameAr,
        nameEn: cells.variant_name_en, priceDeltaYer: priceDeltaYer ?? 0,
        stock: stock ?? 0, lowStockThreshold: variantThreshold,
        isActive, attributes,
      });
      if (product.variants.length > 50) {
        err('variant_sku', 'متغيرات المنتج أكثر من 50');
      }
    }

    // فحوص قاعدة البيانات: ملكية SKU القائمة وحالة المنتج.
    for (const product of bySku.values()) {
      const existing = await db.product.findFirst({
        where: {
          sellerId, deletedAt: null,
          sku: { equals: product.sku, mode: 'insensitive' },
        },
        include: { variants: { where: { deletedAt: null } } },
      });
      if (existing?.archivedAt) {
        errors.push({
          line: product.firstLine, field: 'product_sku',
          messageAr: 'المنتج مؤرشف؛ استعده أولاً ثم استورد',
        });
      }
      if (existing && product.status === 'published'
        && existing.status === 'suspended' && existing.suspendedBy === 'admin') {
        errors.push({
          line: product.firstLine, field: 'status',
          messageAr: 'المنتج موقوف من الإدارة ولا يمكن نشره بالاستيراد',
        });
      }
      for (const v of product.variants) {
        const clash = await db.productVariant.findFirst({
          where: {
            sellerId, deletedAt: null,
            sku: { equals: v.sku, mode: 'insensitive' },
            ...(existing ? { productId: { not: existing.id } } : {}),
          },
          select: { id: true },
        });
        if (clash) {
          errors.push({
            line: v.line, field: 'variant_sku',
            messageAr: 'SKU المتغير مستخدم في منتج آخر عندك',
          });
        }
      }
      if (product.status === 'published') {
        const resulting = new Map<string, { stock: number; isActive: boolean; priceDeltaYer: number }>();
        for (const ev of existing?.variants ?? []) {
          resulting.set(ev.sku.toLowerCase(), {
            stock: ev.stock, isActive: ev.isActive, priceDeltaYer: ev.priceDeltaYer,
          });
        }
        for (const v of product.variants) {
          resulting.set(v.sku.toLowerCase(), {
            stock: v.stock, isActive: v.isActive, priceDeltaYer: v.priceDeltaYer,
          });
        }
        const purchasable = [...resulting.values()].some(
          (v) => v.isActive && v.stock > 0 && product.priceYer + v.priceDeltaYer > 0);
        if (!purchasable) {
          errors.push({
            line: product.firstLine, field: 'status',
            messageAr: 'لا نشر بلا متغير قابل للشراء (نشط وبمخزون وسعر موجب)',
          });
        }
      }
    }
    return {
      products: [...bySku.values()], errors, rowCount: parsed.rows.length,
    };
  }

  async importPreview(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['csv']);
    if (typeof body.csv !== 'string') {
      throw bad('INVALID_CSV', 'حقل csv نصي مطلوب', 'csv text field is required');
    }
    const { products, errors, rowCount } = await this.validateImport(
      this.prisma, sellerId, body.csv);
    let createCount = 0;
    let updateCount = 0;
    if (errors.length === 0) {
      for (const p of products) {
        const existing = await this.prisma.product.findFirst({
          where: {
            sellerId, deletedAt: null,
            sku: { equals: p.sku, mode: 'insensitive' },
          },
          select: { id: true },
        });
        if (existing) updateCount++;
        else createCount++;
      }
    }
    return {
      valid: errors.length === 0, rowCount,
      productCount: products.length,
      variantCount: products.reduce((n, p) => n + p.variants.length, 0),
      createCount, updateCount, errors,
      noteAr: 'معاينة فقط بلا أي كتابة؛ التنفيذ كل-أو-لا-شيء',
    };
  }

  async importApply(user: AuthPrincipal, body: unknown) {
    const sellerId = this.requireSeller(user);
    if (!isRecord(body)) throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    rejectUnknown(body, ['csv', 'idempotencyKey']);
    if (typeof body.csv !== 'string') {
      throw bad('INVALID_CSV', 'حقل csv نصي مطلوب', 'csv text field is required');
    }
    const key = optIdempotencyKey(body);
    if (!key) {
      throw bad('IDEMPOTENCY_KEY_REQUIRED',
        'مفتاح عدم تكرار مطلوب لتنفيذ الاستيراد حتى لا يتكرر عند إعادة الإرسال',
        'Idempotency key is required to apply an import');
    }
    const csvText = body.csv;
    const fileSha256 = sha256(csvText);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'catalog-import:' + sellerId}))`;
      const existingJob = await tx.catalogImportJob.findUnique({
        where: {
          sellerId_idempotencyKey: { sellerId, idempotencyKey: key },
        },
      });
      if (existingJob) {
        if (existingJob.fileSha256 !== fileSha256) {
          throw conflict('IDEMPOTENCY_CONFLICT',
            'مفتاح عدم التكرار مستخدم بملف مختلف', 'Idempotency key already used with a different file');
        }
        return {
          ...(existingJob.result as Record<string, unknown>),
          alreadyApplied: true,
        };
      }
      await this.requireActiveSeller(tx, sellerId);
      const { products, errors, rowCount } = await this.validateImport(
        tx, sellerId, csvText);
      if (errors.length > 0) {
        // كل-أو-لا-شيء: أي خطأ صف يوقف التنفيذ كله بلا كتابة جزئية.
        throw new HttpException({
          code: 'IMPORT_VALIDATION_FAILED',
          messageAr: `الاستيراد مرفوض: ${errors.length} خطأ صف؛ لم يُكتب شيء`,
          messageEn: `Import rejected: ${errors.length} row errors; nothing was written`,
          errors,
        }, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const jobId = `import-${randomUUID()}`;
      let createdCount = 0;
      let updatedCount = 0;
      let variantCount = 0;
      const touchedVariantIds: string[] = [];
      // دفعة 53: لقطات انتقال مفضلة لكل منتج موجود قبل كتابته.
      const favoriteBefore: FavoriteStockBefore = new Map();
      // الدفعة 60: منتجات انتقلت فعلياً إلى published بهذا الاستيراد
      // (جديد منشور أو مسودة نُشرت) لإشعار متابعي المتجر مرة واحدة؛
      // استيراد مسودة أو بقاء منشور منشوراً لا إشعار «جديد» له.
      const firstPublishProductIds: string[] = [];
      const productResults: Array<{ sku: string; id: string; action: string }> = [];
      for (const p of products) {
        const existing = await tx.product.findFirst({
          where: {
            sellerId, deletedAt: null,
            sku: { equals: p.sku, mode: 'insensitive' },
          },
          include: { variants: { where: { deletedAt: null } } },
        });
        let productId: string;
        if (existing) {
          for (const [pid, snap] of await captureFavoriteStockBefore(tx, [existing.id])) {
            favoriteBefore.set(pid, snap);
          }
        }
        if (!existing) {
          productId = `prod-${randomUUID()}`;
          let slug = slugifyProduct(p.nameEn || p.sku);
          const slugTaken = await tx.product.findUnique({
            where: { slug }, select: { id: true },
          });
          if (slugTaken) {
            slug = `${slug}-${productId.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`;
          }
          const max = await tx.product.aggregate({ _max: { sortOrder: true } });
          await tx.product.create({
            data: {
              id: productId, slug, sku: p.sku, categoryId: p.categoryId,
              sellerId, nameAr: p.nameAr, nameEn: p.nameEn,
              descriptionAr: p.descriptionAr, descriptionEn: p.descriptionEn,
              priceYer: p.priceYer, currency: 'YER',
              status: p.status ?? 'draft',
              lowStockThreshold: p.lowStockThreshold ?? 5,
              isDemo: false, sortOrder: (max._max.sortOrder ?? -1) + 1,
              version: 0, createdAt: now, updatedAt: now,
            },
          });
          createdCount++;
          if ((p.status ?? 'draft') === 'published') {
            firstPublishProductIds.push(productId);
          }
          productResults.push({ sku: p.sku, id: productId, action: 'created' });
        } else {
          productId = existing.id;
          await tx.product.update({
            where: { id: productId },
            data: {
              nameAr: p.nameAr, nameEn: p.nameEn, categoryId: p.categoryId,
              descriptionAr: p.descriptionAr, descriptionEn: p.descriptionEn,
              priceYer: p.priceYer,
              ...(p.status ? { status: p.status } : {}),
              ...(p.status === 'published' ? { suspendedBy: null } : {}),
              ...(p.lowStockThreshold !== undefined
                ? { lowStockThreshold: p.lowStockThreshold } : {}),
              version: { increment: 1 }, updatedAt: now,
            },
          });
          updatedCount++;
          if (p.status === 'published' && existing.status !== 'published') {
            firstPublishProductIds.push(productId);
          }
          productResults.push({ sku: p.sku, id: productId, action: 'updated' });
        }
        if (p.tags !== undefined) {
          await tx.productTag.deleteMany({ where: { productId } });
          if (p.tags.length > 0) {
            await tx.productTag.createMany({
              data: p.tags.map((tag, i) => ({ productId, tag, sortOrder: i })),
            });
          }
        }
        const existingVariants = new Map(
          (existing?.variants ?? []).map((v) => [v.sku.toLowerCase(), v]));
        for (const [index, v] of p.variants.entries()) {
          variantCount++;
          const ev = existingVariants.get(v.sku.toLowerCase());
          let variantId: string;
          const stockBefore = ev?.stock ?? 0;
          if (!ev) {
            variantId = `var-${randomUUID()}`;
            await tx.productVariant.create({
              data: {
                id: variantId, productId, sellerId, sku: v.sku,
                nameAr: v.nameAr, nameEn: v.nameEn,
                priceDeltaYer: v.priceDeltaYer, stock: v.stock,
                lowStockThreshold: v.lowStockThreshold ?? null,
                attributes: v.attributes as Prisma.InputJsonValue,
                isActive: v.isActive, sortOrder: index,
                createdAt: now, updatedAt: now,
              },
            });
          } else {
            variantId = ev.id;
            await tx.productVariant.update({
              where: { id: variantId },
              data: {
                nameAr: v.nameAr, nameEn: v.nameEn,
                priceDeltaYer: v.priceDeltaYer, stock: v.stock,
                ...(v.lowStockThreshold !== undefined
                  ? { lowStockThreshold: v.lowStockThreshold } : {}),
                attributes: v.attributes as Prisma.InputJsonValue,
                isActive: v.isActive, updatedAt: now,
              },
            });
          }
          touchedVariantIds.push(variantId);
          const delta = v.stock - stockBefore;
          if (delta !== 0) {
            await tx.stockMovement.create({
              data: {
                id: `smov-${randomUUID()}`, productId, variantId, sellerId,
                type: 'adjust', quantityDelta: delta,
                stockBefore, stockAfter: v.stock,
                referenceType: 'catalog_import', referenceId: jobId,
                reasonAr: `استيراد CSV (${key})`,
                actorUserId: user.userId, actorRole: user.role,
                createdAt: now,
              },
            });
          }
        }
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`, productId, sellerId,
            action: existing ? 'updated' : 'created',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: `استيراد CSV (${key})`, at: now,
          },
        });
      }
      await applyStockAlertTransitions(tx, touchedVariantIds, jobId, now);
      // تنبيه مفضلة عند عودة منتج نافد كلياً باستيراد CSV (53).
      await enqueueFavoriteBackInStockTransitions(
        tx, favoriteBefore, `catalog-import:${jobId}`, now);
      // انخفاض سعر أسطر قوائم محفوظة باستيراد CSV (62) لمنتجات
      // موجودة قبلاً وحدها؛ الجديد لا أسطر محفوظة له.
      await evaluateSavedListPriceDrops(
        tx, [...favoriteBefore.keys()], `catalog-import:${jobId}`, now);
      for (const productId of firstPublishProductIds) {
        await claimFirstPublishAndNotifyFollowers(tx, {
          productId, sellerId, now,
        });
      }
      const summary = {
        jobId, rowCount, createdCount, updatedCount, variantCount,
        products: productResults, alreadyApplied: false,
      };
      await tx.catalogImportJob.create({
        data: {
          id: jobId, sellerId, actorUserId: user.userId,
          idempotencyKey: key, fileSha256, rowCount,
          createdCount, updatedCount, variantCount,
          result: summary as unknown as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return summary;
    }, TX);
    await this.processOutboxInline();
    return result;
  }
}
