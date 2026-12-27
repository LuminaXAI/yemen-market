import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import {
  CATALOG_REPOSITORY,
  CatalogRepository,
} from '../catalog/catalog.repository';
import { normalizeText } from '../catalog/catalog.service';
import {
  ManagedProduct,
  PRODUCT_STATUSES,
  Product,
  ProductAuditAction,
  ProductAuditEntry,
  ProductImage,
  ProductStatus,
  ProductStockSummary,
  ProductVariant,
} from '../catalog/catalog.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { claimFirstPublishAndNotifyFollowers } from '../store-follows/first-publish';
import { applyStockAlertTransitions } from '../inventory/stock-alerts';
import { ProductImagesService } from '../product-images/product-images.service';

/**
 * إدارة البائع لمنتجاته + إشراف الإدارة (الدفعة 3).
 *
 * قواعد ثابتة:
 * - البائع يرى ويدير منتجات متجره فقط؛ منتج بائع آخر = 404 (لا تسريب وجود).
 * - الحالات: draft / published / suspended. الكتالوج العام منشور فقط.
 * - لا نشر بلا متغير قابل للشراء: نشط + مخزون > 0 + سعر وحدة موجب.
 * - إيقاف الإدارة بسبب موثق يمنع البائع من إعادة النشر حتى ترفعه الإدارة.
 * - الحذف منطقي؛ لقطات الطلبات السابقة لا تتأثر بأي تعديل لاحق.
 * - الصور المرفوعة الحقيقية عبر نقاط product-images الموقّعة (الدفعة 10)؛
 *   حقل images هنا للروابط/المفاتيح القديمة الموسومة فقط.
 */

const ARABIC = /[\u0600-\u06FF]/;
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const STORAGE_KEY_PATTERN = /^products\/[A-Za-z0-9._/-]+$/;
const MAX_VARIANTS = 50;
const MAX_IMAGES = 10;
const MAX_TAGS = 20;
const DEFAULT_LOW_STOCK_THRESHOLD = 5;

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}
function notFound() {
  return bilingualError(
    HttpStatus.NOT_FOUND,
    'PRODUCT_NOT_FOUND',
    'المنتج غير موجود',
    'Product not found',
  );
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

function reqString(
  body: Record<string, unknown>,
  key: string,
  code: string,
  ar: string,
  en: string,
  max = 200,
): string {
  const v = body[key];
  if (typeof v !== 'string' || v.trim().length < 2 || v.trim().length > max) {
    throw bad(code, ar, en);
  }
  return v.trim();
}

function optString(
  body: Record<string, unknown>,
  key: string,
  code: string,
  ar: string,
  en: string,
  max = 2000,
): string | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.trim().length > max) throw bad(code, ar, en);
  return v.trim();
}

function reqArabicName(body: Record<string, unknown>, key = 'nameAr'): string {
  const name = reqString(
    body,
    key,
    'INVALID_NAME_AR',
    'الاسم العربي مطلوب ويجب أن يحتوي حروفاً عربية',
    'Arabic name is required and must contain Arabic letters',
    120,
  );
  if (!ARABIC.test(name)) {
    throw bad(
      'INVALID_NAME_AR',
      'الاسم العربي يجب أن يحتوي حروفاً عربية',
      'Arabic name must contain Arabic letters',
    );
  }
  return name;
}

function reqInt(
  value: unknown,
  code: string,
  ar: string,
  en: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw bad(code, ar, en);
  }
  return value as number;
}

export function stockSummary(product: Product): ProductStockSummary {
  const active = product.variants.filter((v) => v.isActive !== false);
  // حد المتغير الخاص يسبق حد المنتج (الدفعة 21).
  const low = active.filter(
    (v) => v.stock <= (v.lowStockThreshold ?? product.lowStockThreshold));
  return {
    totalStock: active.reduce((sum, v) => sum + v.stock, 0),
    purchasableVariantCount: active.filter(
      (v) => v.stock > 0 && product.priceYer + v.priceDeltaYer > 0,
    ).length,
    lowStock: low.length > 0,
    lowStockVariantIds: low.map((v) => v.id),
    outOfStockVariantIds: active.filter((v) => v.stock === 0).map((v) => v.id),
  };
}

function managed(product: Product): ManagedProduct {
  return { ...product, stockSummary: stockSummary(product) };
}

interface VariantInput {
  id?: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  priceDeltaYer: number;
  stock: number;
  lowStockThreshold?: number | null;
  attributes: Record<string, string>;
  isActive: boolean;
}

@Injectable()
export class SellerProductsService {
  constructor(
    @Inject(CATALOG_REPOSITORY)
    private readonly repository: CatalogRepository,
    private readonly productImages: ProductImagesService,
    private readonly prisma: PrismaService,
  ) {}

  // ---------- البائع ----------

  async createProduct(user: AuthPrincipal, body: unknown): Promise<ManagedProduct> {
    const sellerId = await this.requireActiveSeller(user);
    const input = this.parseProductBody(body, false);
    await this.assertCategory(input.categoryId!);
    const variants = input.variants ?? [];
    this.assertPublishableIfNeeded(input.status!, input.priceYer!, variants);
    await this.assertSkuUnique(sellerId, input.sku!, variants, undefined);

    const now = new Date().toISOString();
    const product: Product = {
      id: `prod-${randomUUID()}`,
      sku: input.sku!,
      categoryId: input.categoryId!,
      sellerId,
      nameAr: input.nameAr!,
      nameEn: input.nameEn ?? '',
      descriptionAr: input.descriptionAr ?? '',
      descriptionEn: input.descriptionEn ?? '',
      priceYer: input.priceYer!,
      variants: variants.map((v) => ({ ...v, id: `var-${randomUUID()}` })),
      tags: input.tags ?? [],
      images: input.images ?? [],
      lowStockThreshold: input.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD,
      status: input.status!,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      isDemo: false,
    };
    const auditEntries = [this.auditEntry(product, 'created', user)];
    if (product.status === 'published') {
      auditEntries.push(this.auditEntry(product, 'published', user));
    }
    const saved = await this.repository.createProduct(product, auditEntries);
    return managed(saved);
  }

  async listOwnProducts(
    user: AuthPrincipal,
    params: { q?: string; status?: string; lowStockOnly?: string; categoryId?: string; archived?: string },
  ): Promise<{ data: ManagedProduct[]; meta: Record<string, unknown> }> {
    const sellerId = this.requireSeller(user);
    const all = (await this.repository.listProducts()).filter(
      (p) => p.sellerId === sellerId && !p.deletedAt,
    );
    return this.filterList(all, params);
  }

  async getOwnProduct(user: AuthPrincipal, id: string): Promise<ManagedProduct> {
    const sellerId = this.requireSeller(user);
    return managed(await this.ownProduct(sellerId, id));
  }

  async updateProduct(
    user: AuthPrincipal,
    id: string,
    body: unknown,
  ): Promise<ManagedProduct> {
    const sellerId = await this.requireActiveSeller(user);
    const current = await this.ownProduct(sellerId, id);
    const input = this.parseProductBody(body, true, current);
    if (input.categoryId !== undefined) await this.assertCategory(input.categoryId);

    const next: Product = {
      ...current,
      ...(input.sku !== undefined ? { sku: input.sku } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      ...(input.nameAr !== undefined ? { nameAr: input.nameAr } : {}),
      ...(input.nameEn !== undefined ? { nameEn: input.nameEn } : {}),
      ...(input.descriptionAr !== undefined
        ? { descriptionAr: input.descriptionAr }
        : {}),
      ...(input.descriptionEn !== undefined
        ? { descriptionEn: input.descriptionEn }
        : {}),
      ...(input.priceYer !== undefined ? { priceYer: input.priceYer } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.images !== undefined ? { images: input.images } : {}),
      ...(input.lowStockThreshold !== undefined
        ? { lowStockThreshold: input.lowStockThreshold }
        : {}),
      ...(input.variants !== undefined
        ? { variants: this.mergeVariantIds(current, input.variants) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.assertVariantUnitPrices(next.priceYer, next.variants);
    if (next.status === 'published') {
      this.assertPublishableIfNeeded('published', next.priceYer, next.variants);
    }
    await this.assertSkuUnique(sellerId, next.sku, next.variants, current.id);
    const saved = await this.repository.saveProduct(next, [
      this.auditEntry(next, 'updated', user),
    ]);
    return managed(saved);
  }

  async publish(user: AuthPrincipal, id: string): Promise<ManagedProduct> {
    const sellerId = await this.requireActiveSeller(user);
    const product = await this.ownProduct(sellerId, id);
    if (product.archivedAt) {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'PRODUCT_ARCHIVED',
        'المنتج مؤرشف؛ استعده من الأرشيف قبل نشره',
        'Product is archived; restore it before publishing',
      );
    }
    if (product.status === 'suspended' && product.suspendedBy === 'admin') {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'PRODUCT_SUSPENDED_BY_ADMIN',
        'المنتج موقوف من الإدارة ولا يمكن نشره حتى ترفع الإدارة الإيقاف',
        'Product is suspended by admin and cannot be published until the suspension is lifted',
      );
    }
    this.assertPublishableIfNeeded('published', product.priceYer, product.variants);
    product.status = 'published';
    product.suspendedBy = undefined;
    product.suspensionReasonAr = undefined;
    product.suspensionReasonEn = undefined;
    product.updatedAt = new Date().toISOString();
    const saved = await this.repository.saveProduct(product, [
      this.auditEntry(product, 'published', user),
    ]);
    return managed(saved);
  }


  /**
   * الدفعة 122: نشر البائع كل مسوداته
   * القابلة للنشر دفعة واحدة (إطلاق كتالوج
   * بعد تجهيز). فحص الكود: نشر منتج واحد
   * قائم ونشر الكل غائب، فبُني. البائع
   * النشط وحده لمنتجاته بجسم صارم {reason}
   * إلزامي (3 أحرف فأكثر) وتدقيق published
   * لكل منتج بالسبب. المسودة والموقوف من
   * البائع نفسه بمتغير قابل للشراء (نشط
   * وبمخزون وسعر موجب كما النشر الواحد)
   * يُنشران، والمنشور أصلاً already_published،
   * والمؤرشف والموقوف من الإدارة وغير
   * القابل للنشر يُتخطون بسبب معلن بلا
   * إيقاف الباقي وبلا مساس بمنتجات بائع
   * آخر أو محذوف. أول نشر فعلي يطالب
   * بإشعار المتابعين والبحث المحفوظ داخل
   * المعاملة نفسها (60/67) فلا «جديد» ثانٍ.
   * فراغ عدم تكرار alreadyApplied بلا أثر
   * وبلا تدقيق ثانٍ. قفل نشر الكل وقفل
   * صفوف منتجات البائع مرتبة بالمعرّف
   * يسلسلان التزامن، وفشل منتصف المعاملة
   * rollback للنشر وتدقيقه ومطالباته.
   */
  async publishAllDrafts(user: AuthPrincipal, body: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['reason']);
    const reason = reqString(
      body, 'reason', 'PUBLISH_REASON_REQUIRED',
      'سبب النشر الجماعي مطلوب (3 أحرف فأكثر)',
      'Bulk publish reason is required (at least 3 characters)',
      500,
    );
    if (reason.length < 3) {
      throw bad(
        'PUBLISH_REASON_REQUIRED',
        'سبب النشر الجماعي مطلوب (3 أحرف فأكثر)',
        'Bulk publish reason is required (at least 3 characters)',
      );
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-publish-all:' + sellerId}))`;
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "products"
        WHERE "seller_id" = ${sellerId}
          AND "deleted_at" IS NULL
        ORDER BY "id" ASC FOR UPDATE`;
      const ids = locked.map((r) => r.id);
      const products = ids.length
        ? await tx.product.findMany({
            where: { id: { in: ids } },
            orderBy: { id: 'asc' },
            select: {
              id: true, sku: true, status: true, priceYer: true,
              suspendedBy: true, archivedAt: true,
              variants: {
                where: { deletedAt: null },
                select: {
                  priceDeltaYer: true, stock: true, isActive: true,
                },
              },
            },
          })
        : [];
      const items: { productId: string; sku: string; outcome: string }[] = [];
      let publishedCount = 0;
      let alreadyPublishedCount = 0;
      for (const product of products) {
        if (product.status === 'published' && !product.archivedAt) {
          alreadyPublishedCount += 1;
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'already_published',
          });
          continue;
        }
        if (product.archivedAt) {
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'skipped_archived',
          });
          continue;
        }
        if (product.status === 'suspended'
          && product.suspendedBy === 'admin') {
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'skipped_admin_suspended',
          });
          continue;
        }
        const purchasable = product.variants.some(
          (v) => v.isActive && v.stock > 0
            && product.priceYer + v.priceDeltaYer > 0,
        );
        if (!purchasable) {
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'skipped_not_publishable',
          });
          continue;
        }
        await tx.product.update({
          where: { id: product.id },
          data: {
            status: 'published', suspendedBy: null,
            suspensionReasonAr: null, suspensionReasonEn: null,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`,
            productId: product.id, sellerId,
            action: 'published',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: reason, at: now,
          },
        });
        await claimFirstPublishAndNotifyFollowers(tx, {
          productId: product.id, sellerId, now,
        });
        publishedCount += 1;
        items.push({
          productId: product.id, sku: product.sku,
          outcome: 'published',
        });
      }
      const unpublishedCountAfter = items.filter(
        (i) => i.outcome.startsWith('skipped_'),
      ).length;
      return {
        totalCount: products.length,
        publishedCount,
        alreadyPublishedCount,
        skippedCount: unpublishedCountAfter,
        unpublishedCountAfter,
        items,
        alreadyApplied: publishedCount === 0,
      };
    });
  }

  /**
   * الدفعة 125: إخفاء البائع كل منتجاته
   * المنشورة دفعة واحدة (إيقاف كتالوج
   * مؤقتاً دون إغلاق المتجر). فحص الكود:
   * إخفاء منتج واحد ونشر الكل (122)
   * قائمان وإخفاء الكل غائب، فبُني.
   * البائع النشط وحده لمنتجاته بجسم صارم
   * {reason} إلزامي (3 أحرف فأكثر)
   * وتدقيق unpublished لكل منتج بالسبب.
   * المنشور غير المؤرشف وحده يعود مسودة
   * بزيادة إصدار، والمسودة والموقوف من
   * البائع already_unpublished بلا مساس،
   * والمؤرشف والموقوف من الإدارة يُتخطيان
   * بسبب معلن، ومنتجات بائع آخر والمحذوف
   * ولقطات الطلبات والمخزون لا تُمسّ،
   * وإعادة النشر لاحقاً بالنشر الواحد أو
   * نشر الكل (122) دون «جديد» ثانٍ.
   * فراغ عدم تكرار alreadyApplied بلا
   * أثر وبلا تدقيق ثانٍ. قفل إخفاء الكل
   * وقفل صفوف منتجات البائع مرتبة
   * بالمعرّف يسلسلان التزامن مع نشر
   * الكل، وفشل منتصف المعاملة rollback
   * للإخفاء وتدقيقه.
   */
  async unpublishAll(user: AuthPrincipal, body: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['reason']);
    const reason = reqString(
      body, 'reason', 'UNPUBLISH_REASON_REQUIRED',
      'سبب الإخفاء الجماعي مطلوب (3 أحرف فأكثر)',
      'Bulk unpublish reason is required (at least 3 characters)',
      500,
    );
    if (reason.length < 3) {
      throw bad(
        'UNPUBLISH_REASON_REQUIRED',
        'سبب الإخفاء الجماعي مطلوب (3 أحرف فأكثر)',
        'Bulk unpublish reason is required (at least 3 characters)',
      );
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-unpublish-all:' + sellerId}))`;
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "products"
        WHERE "seller_id" = ${sellerId}
          AND "deleted_at" IS NULL
        ORDER BY "id" ASC FOR UPDATE`;
      const ids = locked.map((r) => r.id);
      const products = ids.length
        ? await tx.product.findMany({
            where: { id: { in: ids } },
            orderBy: { id: 'asc' },
            select: {
              id: true, sku: true, status: true,
              suspendedBy: true, archivedAt: true,
            },
          })
        : [];
      const items: { productId: string; sku: string; outcome: string }[] = [];
      let unpublishedCount = 0;
      let alreadyUnpublishedCount = 0;
      for (const product of products) {
        if (product.archivedAt) {
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'skipped_archived',
          });
          continue;
        }
        if (product.status === 'suspended'
          && product.suspendedBy === 'admin') {
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'skipped_admin_suspended',
          });
          continue;
        }
        if (product.status !== 'published') {
          alreadyUnpublishedCount += 1;
          items.push({
            productId: product.id, sku: product.sku,
            outcome: 'already_unpublished',
          });
          continue;
        }
        await tx.product.update({
          where: { id: product.id },
          data: {
            status: 'draft', suspendedBy: null,
            suspensionReasonAr: null, suspensionReasonEn: null,
            version: { increment: 1 }, updatedAt: now,
          },
        });
        await tx.productAuditLog.create({
          data: {
            id: `paudit-${randomUUID()}`,
            productId: product.id, sellerId,
            action: 'unpublished',
            actorUserId: user.userId, actorRole: user.role,
            reasonAr: reason, at: now,
          },
        });
        unpublishedCount += 1;
        items.push({
          productId: product.id, sku: product.sku,
          outcome: 'unpublished',
        });
      }
      const skippedCount = items.filter(
        (i) => i.outcome.startsWith('skipped_'),
      ).length;
      return {
        totalCount: products.length,
        unpublishedCount,
        alreadyUnpublishedCount,
        skippedCount,
        publishedCountAfter: products.filter(
          (p) => p.status === 'published' && p.archivedAt,
        ).length,
        items,
        alreadyApplied: unpublishedCount === 0,
      };
    });
  }


  /**
   * الدفعة 129: استعادة البائع كل منتجاته المؤرشفة
   * دفعة واحدة (إعادة كتالوج مؤرشف دون اختيار
   * معرّفات). فحص الكود: استعادة منتج واحد
   * واستعادة مجموعة مختارة بالمعرّفات ونشر/إخفاء
   * الكل (122/125) قائمة، واستعادة كل المؤرشف
   * غائبة، فبُنيت. البائع النشط وحده لمنتجاته
   * بجسم صارم {reason} إلزامي (3 أحرف فأكثر)
   * وتدقيق restored لكل منتج بالسبب. المؤرشف غير
   * المحذوف وحده يُستعاد مسودة كما الاستعادة
   * الواحدة (والموقوف من الإدارة يبقى موقوفاً
   * بإيقافه فلا رفع إيقاف ضمنياً)، وغير المؤرشف
   * already_not_archived بلا مساس، ومنتجات بائع
   * آخر والمحذوف ولقطات الطلبات والمخزون لا
   * تُمسّ، ولا نشر تلقائي ولا إشعار «جديد».
   * انتقالات تنبيه مخزون المتغيرات كما الاستعادة
   * الواحدة داخل المعاملة. فراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ. قفل
   * استعادة الكل وقفل صفوف منتجات البائع مرتبة
   * بالمعرّف يسلسلان التزامن، وفشل منتصف
   * المعاملة rollback للاستعادة وتدقيقها.
   */
  async restoreAllArchived(user: AuthPrincipal, body: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['reason']);
    const reason = reqString(
      body, 'reason', 'RESTORE_REASON_REQUIRED',
      'سبب الاستعادة الجماعية مطلوب (3 أحرف فأكثر)',
      'Bulk restore reason is required (at least 3 characters)', 500);
    if (reason.length < 3) {
      throw bad('RESTORE_REASON_REQUIRED',
        'سبب الاستعادة الجماعية مطلوب (3 أحرف فأكثر)',
        'Bulk restore reason is required (at least 3 characters)');
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-restore-all:' + sellerId}))`;
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "products"
        WHERE "seller_id" = ${sellerId} AND "deleted_at" IS NULL
        ORDER BY "id" ASC FOR UPDATE`;
      const ids = locked.map((r) => r.id);
      const products = ids.length ? await tx.product.findMany({
        where: { id: { in: ids } }, orderBy: { id: 'asc' },
        select: { id: true, sku: true, status: true,
          suspendedBy: true, archivedAt: true,
          variants: { where: { deletedAt: null }, select: { id: true } } },
      }) : [];
      const items: { productId: string; sku: string; outcome: string }[] = [];
      let restoredCount = 0; let alreadyNotArchivedCount = 0;
      for (const product of products) {
        if (!product.archivedAt) {
          alreadyNotArchivedCount += 1;
          items.push({ productId: product.id, sku: product.sku,
            outcome: 'already_not_archived' }); continue;
        }
        const adminSuspended = product.status === 'suspended'
          && product.suspendedBy === 'admin';
        await tx.product.update({ where: { id: product.id }, data: {
          archivedAt: null, archivedByUserId: null,
          ...(adminSuspended ? {} : { status: 'draft', suspendedBy: null }),
          version: { increment: 1 }, updatedAt: now } });
        await tx.productAuditLog.create({ data: {
          id: `paudit-${randomUUID()}`, productId: product.id, sellerId,
          action: 'restored', actorUserId: user.userId,
          actorRole: user.role, reasonAr: reason, at: now } });
        await applyStockAlertTransitions(tx,
          product.variants.map((v) => v.id),
          `restore:${product.id}:${now.getTime()}`, now);
        restoredCount += 1;
        items.push({ productId: product.id, sku: product.sku,
          outcome: 'restored' });
      }
      return { totalCount: products.length, restoredCount,
        alreadyNotArchivedCount, skippedCount: 0,
        archivedCountAfter: 0, items,
        alreadyApplied: restoredCount === 0 };
    });
  }

  /**
   * الدفعة 130: أرشفة البائع كل منتجاته غير
   * المؤرشفة دفعة واحدة (إغلاق كتالوج دون اختيار
   * معرّفات). فحص الكود: أرشفة منتج واحد ومجموعة
   * مختارة بالمعرّفات ونشر/إخفاء/استعادة الكل
   * (122/125/129) قائمة، وأرشفة كل غير المؤرشف
   * غائبة، فبُنيت. البائع النشط وحده لمنتجاته
   * بجسم صارم {reason} إلزامي (3 أحرف فأكثر)
   * وتدقيق archived لكل منتج بالسبب. غير المؤرشف
   * غير المحذوف وحده يُؤرشف كما الأرشفة الواحدة
   * (يُخفى فوراً بفرض مسودة، والموقوف من الإدارة
   * يبقى موقوفاً بإيقافه فلا رفع إيقاف ضمنياً)،
   * والمؤرشف أصلاً already_archived بلا مساس،
   * ومنتجات بائع آخر والمحذوف ولقطات الطلبات
   * والمخزون لا تُمسّ، ولا حذف ولا إشعار.
   * انتقالات تنبيه مخزون المتغيرات كما الأرشفة
   * الواحدة داخل المعاملة. فراغ عدم تكرار
   * alreadyApplied بلا أثر وبلا تدقيق ثانٍ. قفل
   * أرشفة الكل وقفل صفوف منتجات البائع مرتبة
   * بالمعرّف يسلسلان التزامن، وفشل منتصف
   * المعاملة rollback للأرشفة وتدقيقها.
   */
  async archiveAll(user: AuthPrincipal, body: unknown) {
    const sellerId = await this.requireActiveSeller(user);
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['reason']);
    const reason = reqString(
      body, 'reason', 'ARCHIVE_REASON_REQUIRED',
      'سبب الأرشفة الجماعية مطلوب (3 أحرف فأكثر)',
      'Bulk archive reason is required (at least 3 characters)', 500);
    if (reason.length < 3) {
      throw bad('ARCHIVE_REASON_REQUIRED',
        'سبب الأرشفة الجماعية مطلوب (3 أحرف فأكثر)',
        'Bulk archive reason is required (at least 3 characters)');
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-archive-all:' + sellerId}))`;
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "products"
        WHERE "seller_id" = ${sellerId} AND "deleted_at" IS NULL
        ORDER BY "id" ASC FOR UPDATE`;
      const ids = locked.map((r) => r.id);
      const products = ids.length ? await tx.product.findMany({
        where: { id: { in: ids } }, orderBy: { id: 'asc' },
        select: { id: true, sku: true, status: true,
          suspendedBy: true, archivedAt: true,
          variants: { where: { deletedAt: null }, select: { id: true } } },
      }) : [];
      const items: { productId: string; sku: string; outcome: string }[] = [];
      let archivedCount = 0; let alreadyArchivedCount = 0;
      for (const product of products) {
        if (product.archivedAt) {
          alreadyArchivedCount += 1;
          items.push({ productId: product.id, sku: product.sku,
            outcome: 'already_archived' }); continue;
        }
        const adminSuspended = product.status === 'suspended'
          && product.suspendedBy === 'admin';
        await tx.product.update({ where: { id: product.id }, data: {
          archivedAt: now, archivedByUserId: user.userId,
          ...(adminSuspended ? {} : { status: 'draft', suspendedBy: null }),
          version: { increment: 1 }, updatedAt: now } });
        await tx.productAuditLog.create({ data: {
          id: `paudit-${randomUUID()}`, productId: product.id, sellerId,
          action: 'archived', actorUserId: user.userId,
          actorRole: user.role, reasonAr: reason, at: now } });
        await applyStockAlertTransitions(tx,
          product.variants.map((v) => v.id),
          `archive:${product.id}:${now.getTime()}`, now);
        archivedCount += 1;
        items.push({ productId: product.id, sku: product.sku,
          outcome: 'archived' });
      }
      return { totalCount: products.length, archivedCount,
        alreadyArchivedCount, skippedCount: 0,
        archivedCountAfter: products.length,
        publishedCountAfter: products.filter(
          (p) => p.status === 'published' && p.archivedAt).length,
        items, alreadyApplied: archivedCount === 0 };
    });
  }

  async unpublish(user: AuthPrincipal, id: string): Promise<ManagedProduct> {
    const sellerId = await this.requireActiveSeller(user);
    const product = await this.ownProduct(sellerId, id);
    if (product.status === 'suspended' && product.suspendedBy === 'admin') {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'PRODUCT_SUSPENDED_BY_ADMIN',
        'المنتج موقوف من الإدارة',
        'Product is suspended by admin',
      );
    }
    product.status = 'draft';
    product.suspendedBy = undefined;
    product.updatedAt = new Date().toISOString();
    const saved = await this.repository.saveProduct(product, [
      this.auditEntry(product, 'unpublished', user),
    ]);
    return managed(saved);
  }

  /** إيقاف البائع لمنتجه بنفسه (يستطيع إعادة نشره لاحقاً). */
  async suspendOwn(user: AuthPrincipal, id: string): Promise<ManagedProduct> {
    const sellerId = await this.requireActiveSeller(user);
    const product = await this.ownProduct(sellerId, id);
    if (product.status === 'suspended' && product.suspendedBy === 'admin') {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'PRODUCT_SUSPENDED_BY_ADMIN',
        'المنتج موقوف من الإدارة أصلاً',
        'Product is already suspended by admin',
      );
    }
    product.status = 'suspended';
    product.suspendedBy = 'seller';
    product.updatedAt = new Date().toISOString();
    const saved = await this.repository.saveProduct(product, [
      this.auditEntry(product, 'suspended', user),
    ]);
    return managed(saved);
  }

  async deleteOwn(user: AuthPrincipal, id: string): Promise<{ id: string; deleted: true }> {
    const sellerId = await this.requireActiveSeller(user);
    const product = await this.ownProduct(sellerId, id);
    product.deletedAt = new Date().toISOString();
    product.updatedAt = product.deletedAt;
    const saved = await this.repository.saveProduct(product, [
      this.auditEntry(product, 'deleted', user),
    ]);
    // صور المنتج المحذوف فقط: حذف منطقي + ملفات، والفشل مسجّل قابل
    // لإعادة المحاولة بالتنظيف فلا يتيم بلا سجل (الدفعة 10).
    await this.productImages.deleteProductImages(saved.id, user);
    return { id: saved.id, deleted: true };
  }

  async ownAudit(user: AuthPrincipal, id: string): Promise<ProductAuditEntry[]> {
    const sellerId = this.requireSeller(user);
    await this.ownProduct(sellerId, id);
    return this.repository.listProductAudit(id);
  }

  // ---------- الإدارة ----------

  async listAllProducts(params: {
    q?: string;
    status?: string;
    lowStockOnly?: string;
    categoryId?: string;
    sellerId?: string;
    archived?: string;
  }): Promise<{ data: ManagedProduct[]; meta: Record<string, unknown> }> {
    let all = (await this.repository.listProducts()).filter((p) => !p.deletedAt);
    if (params.sellerId) all = all.filter((p) => p.sellerId === params.sellerId);
    return this.filterList(all, params);
  }

  async getAnyProduct(id: string): Promise<ManagedProduct> {
    const product = await this.repository.findProductById(id);
    if (!product || product.deletedAt) throw notFound();
    return managed(product);
  }

  async adminSuspend(
    user: AuthPrincipal,
    id: string,
    body: unknown,
  ): Promise<ManagedProduct> {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, ['reasonAr', 'reasonEn']);
    const reasonAr = reqString(
      body,
      'reasonAr',
      'SUSPENSION_REASON_REQUIRED',
      'سبب الإيقاف بالعربية مطلوب',
      'Suspension reason in Arabic is required',
      500,
    );
    const reasonEn =
      optString(body, 'reasonEn', 'INVALID_REASON', 'سبب غير صالح', 'Invalid reason', 500) ??
      '';
    const product = await this.repository.findProductById(id);
    if (!product || product.deletedAt) throw notFound();
    product.status = 'suspended';
    product.suspendedBy = 'admin';
    product.suspensionReasonAr = reasonAr;
    product.suspensionReasonEn = reasonEn;
    product.updatedAt = new Date().toISOString();
    const saved = await this.repository.saveProduct(product, [
      this.auditEntry(product, 'suspended', user, reasonAr, reasonEn),
    ]);
    return managed(saved);
  }

  async adminUnsuspend(user: AuthPrincipal, id: string): Promise<ManagedProduct> {
    const product = await this.repository.findProductById(id);
    if (!product || product.deletedAt) throw notFound();
    if (product.status !== 'suspended' || product.suspendedBy !== 'admin') {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'PRODUCT_NOT_ADMIN_SUSPENDED',
        'المنتج ليس موقوفاً من الإدارة',
        'Product is not suspended by admin',
      );
    }
    product.status = 'draft';
    product.suspendedBy = undefined;
    product.suspensionReasonAr = undefined;
    product.suspensionReasonEn = undefined;
    product.updatedAt = new Date().toISOString();
    const saved = await this.repository.saveProduct(product, [
      this.auditEntry(product, 'unsuspended', user),
    ]);
    return managed(saved);
  }

  async allAudit(productId?: string): Promise<ProductAuditEntry[]> {
    return this.repository.listProductAudit(productId);
  }

  // ---------- داخلي ----------

  private requireSeller(user: AuthPrincipal): string {
    if (!user.sellerId) {
      throw bilingualError(
        HttpStatus.FORBIDDEN,
        'SELLER_STORE_MISSING',
        'حساب البائع غير مرتبط بمتجر',
        'Seller account is not linked to a store',
      );
    }
    return user.sellerId;
  }

  /**
   * كتابة المنتجات لمتجر نشط فقط (الدفعة 9): الموقوف من الإدارة
   * يقرأ منتجاته وطلباته ولا ينشئ/يعدّل/ينشر حتى إعادة التفعيل.
   */
  private async requireActiveSeller(user: AuthPrincipal): Promise<string> {
    const sellerId = this.requireSeller(user);
    const status = await this.repository.getSellerStatus(sellerId);
    if (status !== 'active') {
      throw bilingualError(
        HttpStatus.FORBIDDEN,
        'SELLER_SUSPENDED',
        'متجرك موقوف مؤقتاً من الإدارة، لا يمكن إنشاء أو تعديل أو نشر منتجات حتى إعادة التفعيل',
        'Your store is suspended by admin; product changes are blocked until reactivation',
      );
    }
    return sellerId;
  }

  private async ownProduct(sellerId: string, id: string): Promise<Product> {
    const product = await this.repository.findProductById(id);
    if (!product || product.deletedAt || product.sellerId !== sellerId) {
      throw notFound();
    }
    return product;
  }

  private async assertCategory(categoryId: string): Promise<void> {
    // الدفعة 38: البائع يختار من المنشور القابل للاختيار فقط؛
    // مسودة/مؤرشف/غير قابل للاختيار كغير الموجود بلا تجاوز صلاحيات.
    const categories = await this.repository.listCategories();
    const category = categories.find((c) => c.id === categoryId);
    if (!category || category.sellerSelectable === false) {
      throw bad('UNKNOWN_CATEGORY',
        'التصنيف غير موجود أو غير متاح لاختيار البائع',
        'Category not found or not selectable by sellers');
    }
  }

  private async assertSkuUnique(
    sellerId: string,
    productSku: string,
    variants: Array<{ sku: string }>,
    excludeProductId: string | undefined,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const v of variants) {
      const key = v.sku.toLowerCase();
      if (seen.has(key)) {
        throw bad(
          'DUPLICATE_VARIANT_SKU',
          `رمز SKU مكرر بين المتغيرات: ${v.sku}`,
          `Duplicate variant SKU: ${v.sku}`,
        );
      }
      seen.add(key);
    }
    const others = (await this.repository.listProducts()).filter(
      (p) => p.sellerId === sellerId && !p.deletedAt && p.id !== excludeProductId,
    );
    if (others.some((p) => p.sku.toLowerCase() === productSku.toLowerCase())) {
      throw bilingualError(
        HttpStatus.CONFLICT,
        'DUPLICATE_PRODUCT_SKU',
        'رمز SKU للمنتج مستخدم عندك في منتج آخر',
        'Product SKU is already used by another of your products',
      );
    }
    const otherVariantSkus = new Set(
      others.flatMap((p) => p.variants.map((v) => v.sku.toLowerCase())),
    );
    for (const v of variants) {
      if (otherVariantSkus.has(v.sku.toLowerCase())) {
        throw bilingualError(
          HttpStatus.CONFLICT,
          'DUPLICATE_VARIANT_SKU',
          `رمز SKU للمتغير مستخدم عندك في منتج آخر: ${v.sku}`,
          `Variant SKU is already used by another of your products: ${v.sku}`,
        );
      }
    }
  }

  private assertVariantUnitPrices(
    priceYer: number,
    variants: Array<{ priceDeltaYer: number; sku: string }>,
  ): void {
    for (const v of variants) {
      if (priceYer + v.priceDeltaYer <= 0) {
        throw bad(
          'INVALID_VARIANT_PRICE',
          `سعر المتغير ${v.sku} يجب أن يكون موجباً بالريال اليمني`,
          `Variant ${v.sku} price must be positive in YER`,
        );
      }
    }
  }

  private assertPublishableIfNeeded(
    status: ProductStatus,
    priceYer: number,
    variants: Array<Pick<ProductVariant, 'priceDeltaYer' | 'stock' | 'isActive' | 'sku'>>,
  ): void {
    this.assertVariantUnitPrices(priceYer, variants);
    if (status !== 'published') return;
    const purchasable = variants.some(
      (v) => v.isActive !== false && v.stock > 0 && priceYer + v.priceDeltaYer > 0,
    );
    if (!purchasable) {
      throw bad(
        'PRODUCT_NOT_PUBLISHABLE',
        'لا يمكن نشر منتج بلا متغير قابل للشراء (نشط وبمخزون وسعر موجب)',
        'Cannot publish a product without a purchasable variant (active, in stock, positive price)',
      );
    }
  }

  private mergeVariantIds(
    current: Product,
    inputs: VariantInput[],
  ): ProductVariant[] {
    const existingIds = new Set(current.variants.map((v) => v.id));
    const seen = new Set<string>();
    return inputs.map((v) => {
      let id = v.id;
      if (id !== undefined) {
        if (!existingIds.has(id) || seen.has(id)) {
          throw bad(
            'INVALID_VARIANT_ID',
            'معرّف متغير غير صالح أو مكرر',
            'Invalid or duplicate variant id',
          );
        }
      } else {
        id = `var-${randomUUID()}`;
      }
      seen.add(id);
      return {
        id,
        sku: v.sku,
        nameAr: v.nameAr,
        nameEn: v.nameEn,
        priceDeltaYer: v.priceDeltaYer,
        stock: v.stock,
        lowStockThreshold: v.lowStockThreshold ?? null,
        attributes: v.attributes,
        isActive: v.isActive,
      };
    });
  }

  private filterList(
    all: Product[],
    params: { q?: string; status?: string; lowStockOnly?: string; categoryId?: string; archived?: string },
  ): { data: ManagedProduct[]; meta: Record<string, unknown> } {
    let status: ProductStatus | undefined;
    if (params.status !== undefined) {
      if (!PRODUCT_STATUSES.includes(params.status as ProductStatus)) {
        throw bad('INVALID_STATUS', 'حالة منتج غير صالحة', 'Invalid product status');
      }
      status = params.status as ProductStatus;
    }
    let lowStockOnly = false;
    if (params.lowStockOnly !== undefined) {
      if (params.lowStockOnly === 'true') lowStockOnly = true;
      else if (params.lowStockOnly !== 'false') {
        throw bad(
          'INVALID_LOW_STOCK_ONLY',
          'قيمة lowStockOnly يجب أن تكون true أو false',
          'lowStockOnly must be true or false',
        );
      }
    }
    // الأرشيف مخفي افتراضياً؛ archived=true يعرض المؤرشف فقط،
    // وarchived=all يعرض الكل (الدفعة 21).
    if (params.archived !== undefined
      && !['true', 'false', 'all'].includes(params.archived)) {
      throw bad('INVALID_ARCHIVED', 'قيمة archived يجب أن تكون true أو false أو all', 'archived must be true, false or all');
    }
    const q = params.q ? normalizeText(params.q) : '';
    let filtered = params.archived === 'all'
      ? all
      : all.filter((p) => (params.archived === 'true' ? !!p.archivedAt : !p.archivedAt));
    if (status) filtered = filtered.filter((p) => p.status === status);
    if (params.categoryId) {
      filtered = filtered.filter((p) => p.categoryId === params.categoryId);
    }
    if (q) {
      filtered = filtered.filter((p) =>
        [p.nameAr, p.nameEn, p.sku, ...p.tags, ...p.variants.map((v) => v.sku)].some(
          (text) => normalizeText(text).includes(q),
        ),
      );
    }
    const withSummary = filtered.map(managed);
    const data = lowStockOnly
      ? withSummary.filter((p) => p.stockSummary.lowStock)
      : withSummary;
    return {
      data,
      meta: {
        count: data.length,
        lowStockCount: withSummary.filter((p) => p.stockSummary.lowStock).length,
        countsByStatus: {
          draft: all.filter((p) => p.status === 'draft').length,
          published: all.filter((p) => p.status === 'published').length,
          suspended: all.filter((p) => p.status === 'suspended').length,
        },
        archivedCount: all.filter((p) => !!p.archivedAt).length,
      },
    };
  }

  /** مدخل تدقيق يُكتب بمعاملة كتابة المنتج نفسها (DB-3). */
  private auditEntry(
    product: Product,
    action: ProductAuditAction,
    user: AuthPrincipal,
    reasonAr?: string,
    reasonEn?: string,
  ): ProductAuditEntry {
    return {
      id: `paudit-${randomUUID()}`,
      productId: product.id,
      sellerId: product.sellerId,
      action,
      actorUserId: user.userId,
      actorRole: user.role,
      reasonAr,
      reasonEn,
      at: new Date().toISOString(),
    };
  }

  private parseProductBody(
    body: unknown,
    partial: boolean,
    current?: Product,
  ): {
    sku?: string;
    categoryId?: string;
    nameAr?: string;
    nameEn?: string;
    descriptionAr?: string;
    descriptionEn?: string;
    priceYer?: number;
    variants?: VariantInput[];
    tags?: string[];
    images?: ProductImage[];
    lowStockThreshold?: number;
    status?: ProductStatus;
  } {
    if (!isRecord(body)) {
      throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
    }
    rejectUnknown(body, [
      'sku',
      'categoryId',
      'nameAr',
      'nameEn',
      'descriptionAr',
      'descriptionEn',
      'priceYer',
      'variants',
      'tags',
      'images',
      'lowStockThreshold',
      'status',
    ]);
    if (partial && Object.keys(body).length === 0) {
      throw bad('EMPTY_UPDATE', 'لا توجد حقول للتعديل', 'No fields to update');
    }
    if (partial && body.status !== undefined) {
      throw bad(
        'STATUS_VIA_ACTION',
        'غيّر الحالة عبر نقاط النشر/الإيقاف لا عبر التعديل',
        'Change status via publish/suspend actions, not via update',
      );
    }

    const out: ReturnType<SellerProductsService['parseProductBody']> = {};
    const need = (key: string) => !partial || body[key] !== undefined;

    if (need('sku')) {
      const sku = reqString(body, 'sku', 'INVALID_SKU', 'رمز SKU مطلوب', 'SKU is required', 64);
      if (!SKU_PATTERN.test(sku)) {
        throw bad(
          'INVALID_SKU',
          'رمز SKU يجب أن يكون حروفاً/أرقاماً لاتينية مع ._- فقط',
          'SKU must be Latin letters/digits with ._- only',
        );
      }
      out.sku = sku;
    }
    if (need('categoryId')) {
      out.categoryId = reqString(
        body,
        'categoryId',
        'INVALID_CATEGORY',
        'التصنيف مطلوب',
        'Category is required',
        64,
      );
    }
    if (need('nameAr')) out.nameAr = reqArabicName(body);
    if (body.nameEn !== undefined) {
      out.nameEn = optString(body, 'nameEn', 'INVALID_NAME_EN', 'الاسم الإنجليزي غير صالح', 'Invalid English name', 120);
    }
    if (body.descriptionAr !== undefined) {
      out.descriptionAr = optString(body, 'descriptionAr', 'INVALID_DESCRIPTION', 'الوصف غير صالح', 'Invalid description');
    }
    if (body.descriptionEn !== undefined) {
      out.descriptionEn = optString(body, 'descriptionEn', 'INVALID_DESCRIPTION', 'الوصف غير صالح', 'Invalid description');
    }
    if (need('priceYer')) {
      out.priceYer = reqInt(
        body.priceYer,
        'INVALID_PRICE',
        'السعر يجب أن يكون عدداً صحيحاً موجباً بالريال اليمني',
        'Price must be a positive integer in YER',
        1,
      );
    }
    if (body.lowStockThreshold !== undefined) {
      out.lowStockThreshold = reqInt(
        body.lowStockThreshold,
        'INVALID_LOW_STOCK_THRESHOLD',
        'حد المخزون المنخفض يجب أن يكون عدداً صحيحاً غير سالب',
        'Low-stock threshold must be a non-negative integer',
        0,
        100000,
      );
    }
    if (body.tags !== undefined) out.tags = this.parseTags(body.tags);
    if (body.images !== undefined) out.images = this.parseImages(body.images);
    if (body.variants !== undefined) {
      out.variants = this.parseVariants(body.variants, partial ? current : undefined);
    } else if (!partial) {
      out.variants = [];
    }
    if (!partial) {
      const status = body.status ?? 'draft';
      if (status !== 'draft' && status !== 'published') {
        throw bad(
          'INVALID_STATUS',
          'حالة الإنشاء يجب أن تكون draft أو published',
          'Create status must be draft or published',
        );
      }
      out.status = status;
    }
    return out;
  }

  private parseTags(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > MAX_TAGS) {
      throw bad('INVALID_TAGS', 'الكلمات المفتاحية غير صالحة', 'Invalid tags');
    }
    const tags = value.map((t) => {
      if (typeof t !== 'string' || t.trim().length < 1 || t.trim().length > 40) {
        throw bad('INVALID_TAGS', 'كلمة مفتاحية غير صالحة', 'Invalid tag');
      }
      return t.trim();
    });
    return [...new Set(tags)];
  }

  private parseImages(value: unknown): ProductImage[] {
    if (!Array.isArray(value) || value.length > MAX_IMAGES) {
      throw bad('INVALID_IMAGES', 'الصور غير صالحة', 'Invalid images');
    }
    return value.map((img) => {
      if (!isRecord(img)) {
        throw bad('INVALID_IMAGES', 'صورة غير صالحة', 'Invalid image');
      }
      rejectUnknown(img, ['url', 'storageKey', 'altAr', 'altEn', 'isDemo']);
      const url = optString(img, 'url', 'INVALID_IMAGE_URL', 'رابط صورة غير صالح', 'Invalid image URL', 500);
      const storageKey = optString(
        img,
        'storageKey',
        'INVALID_STORAGE_KEY',
        'مفتاح تخزين صورة غير صالح',
        'Invalid image storage key',
        300,
      );
      if (!url && !storageKey) {
        throw bad(
          'INVALID_IMAGES',
          'كل صورة تحتاج رابطاً أو مفتاح تخزين',
          'Each image needs a URL or a storage key',
        );
      }
      if (url && !/^https?:\/\/[^\s]+$/.test(url)) {
        throw bad('INVALID_IMAGE_URL', 'رابط الصورة يجب أن يبدأ بـ http أو https', 'Image URL must start with http or https');
      }
      if (
        (storageKey &&
          /^products\/[0-9a-f-]{36}(_thumb|_medium|_large)?\.(jpg|png|webp)$/.test(storageKey)) ||
        (url && url.includes('/product-images/'))
      ) {
        throw bad(
          'IMAGE_MANAGED_VIA_UPLOAD',
          'الصور المرفوعة تُدار عبر رفع الصور الموقّع لا عبر حقل الصور',
          'Uploaded images are managed via signed image upload, not the images field',
        );
      }
      if (storageKey && !STORAGE_KEY_PATTERN.test(storageKey)) {
        throw bad(
          'INVALID_STORAGE_KEY',
          'مفتاح التخزين يجب أن يبدأ بـ products/',
          'Storage key must start with products/',
        );
      }
      if (img.isDemo !== undefined && typeof img.isDemo !== 'boolean') {
        throw bad('INVALID_IMAGES', 'وسم الصورة التجريبية غير صالح', 'Invalid image demo flag');
      }
      return {
        ...(url ? { url } : {}),
        ...(storageKey ? { storageKey } : {}),
        ...(typeof img.altAr === 'string' ? { altAr: img.altAr.trim() } : {}),
        ...(typeof img.altEn === 'string' ? { altEn: img.altEn.trim() } : {}),
        isDemo: img.isDemo === true,
      };
    });
  }

  private parseVariants(value: unknown, current?: Product): VariantInput[] {
    if (!Array.isArray(value) || value.length > MAX_VARIANTS) {
      throw bad('INVALID_VARIANTS', 'المتغيرات غير صالحة', 'Invalid variants');
    }
    return value.map((raw) => {
      if (!isRecord(raw)) {
        throw bad('INVALID_VARIANTS', 'متغير غير صالح', 'Invalid variant');
      }
      rejectUnknown(raw, [
        'id',
        'sku',
        'nameAr',
        'nameEn',
        'priceDeltaYer',
        'stock',
        'lowStockThreshold',
        'attributes',
        'isActive',
      ]);
      const sku = reqString(raw, 'sku', 'INVALID_SKU', 'رمز SKU للمتغير مطلوب', 'Variant SKU is required', 64);
      if (!SKU_PATTERN.test(sku)) {
        throw bad('INVALID_SKU', 'رمز SKU للمتغير غير صالح', 'Invalid variant SKU');
      }
      const attributes: Record<string, string> = {};
      if (raw.attributes !== undefined) {
        if (!isRecord(raw.attributes) || Object.keys(raw.attributes).length > 10) {
          throw bad('INVALID_ATTRIBUTES', 'خصائص المتغير غير صالحة', 'Invalid variant attributes');
        }
        for (const [k, v] of Object.entries(raw.attributes)) {
          if (typeof v !== 'string' || v.trim().length < 1 || v.trim().length > 60) {
            throw bad('INVALID_ATTRIBUTES', 'خاصية متغير غير صالحة', 'Invalid variant attribute');
          }
          attributes[k] = v.trim();
        }
      }
      if (raw.isActive !== undefined && typeof raw.isActive !== 'boolean') {
        throw bad('INVALID_VARIANTS', 'حالة نشاط المتغير غير صالحة', 'Invalid variant active flag');
      }
      if (raw.id !== undefined && (typeof raw.id !== 'string' || !current)) {
        throw bad(
          'INVALID_VARIANT_ID',
          'معرّف المتغير يُقبل عند التعديل فقط',
          'Variant id is only accepted on update',
        );
      }
      return {
        ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
        sku,
        nameAr: reqArabicName(raw),
        nameEn:
          optString(raw, 'nameEn', 'INVALID_NAME_EN', 'اسم متغير إنجليزي غير صالح', 'Invalid variant English name', 120) ?? '',
        priceDeltaYer: reqInt(
          raw.priceDeltaYer ?? 0,
          'INVALID_VARIANT_PRICE',
          'فرق سعر المتغير يجب أن يكون عدداً صحيحاً بالريال اليمني',
          'Variant price delta must be an integer in YER',
          -100000000,
          100000000,
        ),
        stock: reqInt(
          raw.stock,
          'INVALID_STOCK',
          'المخزون يجب أن يكون عدداً صحيحاً غير سالب',
          'Stock must be a non-negative integer',
          0,
          1000000,
        ),
        lowStockThreshold:
          raw.lowStockThreshold === undefined || raw.lowStockThreshold === null
            ? null
            : reqInt(
                raw.lowStockThreshold,
                'INVALID_LOW_STOCK_THRESHOLD',
                'حد تنبيه المتغير عدد صحيح غير سالب أو null للوراثة',
                'Variant low-stock threshold must be a non-negative integer or null',
                0,
                100000,
              ),
        attributes,
        isActive: raw.isActive !== false,
      };
    });
  }
}
