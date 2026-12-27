import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { ImageSigningService } from '../product-images/image-signing';
import { loadPublicClosures } from '../seller-closure/closure-shared';

/**
 * مفضلة ومقارنة العميل (الدفعة 17) في PostgreSQL بعزل حساب صارم:
 * كل عملية بمفتاح العميل الحالي وحده، فلا قراءة ولا حذف لقائمة غيره.
 * منتج أُخفي بعد حفظه يظهر «غير متاح» بلقطة الاسم فقط — لا سعر ولا
 * مخزون ولا بيانات بائع تُسرَّب من منتج غير منشور أو بائع موقوف.
 */
export const MAX_FAVORITES = 200;
export const MAX_COMPARE = 4;

function bad(code: string, ar: string, en: string, status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signing: ImageSigningService,
  ) {}

  private productIdOf(body: unknown): string {
    const dto = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'productId') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const id = typeof dto.productId === 'string' ? dto.productId.trim() : '';
    if (!id || id.length > 128) {
      throw bad('PRODUCT_REQUIRED', 'المنتج مطلوب', 'Product is required');
    }
    return id;
  }

  /** منتج عام قابل للحفظ: منشور غير محذوف وبائع نشط، وإلا 404 كغير الموجود. */
  private async publicProduct(tx: Prisma.TransactionClient, idOrSlug: string) {
    const include = {
      seller: { select: { id: true, slug: true, nameAr: true, nameEn: true, status: true, cityAr: true, cityEn: true, governorateCode: true, districtCode: true, isDemo: true } },
      variants: { where: { deletedAt: null, isActive: true }, select: { priceDeltaYer: true, stock: true } },
      images: { where: { status: 'ready' }, orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }], take: 1 },
    };
    let row = await tx.product.findUnique({ where: { id: idOrSlug }, include });
    if (!row) row = await tx.product.findUnique({ where: { slug: idOrSlug }, include });
    if (!row || row.status !== 'published' || row.deletedAt || row.seller.status !== 'active') {
      throw bad('PRODUCT_NOT_FOUND', 'المنتج غير موجود', 'Product not found', HttpStatus.NOT_FOUND);
    }
    return row;
  }

  private summarize(row: Awaited<ReturnType<DiscoveryService['publicProduct']>>) {
    const prices = row.variants.map((v) => row.priceYer + v.priceDeltaYer);
    const stock = row.variants.reduce((sum, v) => sum + Math.max(0, v.stock), 0);
    const image = row.images[0];
    const uploaded = !!image?.mimeType && !!image.storageKey;
    return {
      available: true as const,
      productId: row.id,
      slug: row.slug ?? undefined,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      minPriceYer: prices.length ? Math.min(...prices) : null,
      totalStock: stock,
      inStock: stock > 0,
      isDemo: row.isDemo,
      seller: {
        id: row.seller.id, slug: row.seller.slug ?? undefined,
        nameAr: row.seller.nameAr, nameEn: row.seller.nameEn,
        cityAr: row.seller.cityAr, cityEn: row.seller.cityEn,
        governorateCode: row.seller.governorateCode,
        districtCode: row.seller.districtCode ?? undefined,
        isDemo: row.seller.isDemo,
      },
      imageUrl: image
        ? uploaded
          ? this.signing.viewUrl({ imageId: image.id, sellerId: image.sellerId, productId: image.productId, variant: 'thumb', audience: 'public' })
          : image.url ?? undefined
        : undefined,
    };
  }

  private async present(customerId: string, kind: 'favorite' | 'compare') {
    const rows = kind === 'favorite'
      ? await this.prisma.customerFavorite.findMany({
          where: { customerId }, orderBy: { seq: 'desc' },
          select: { productId: true, nameSnapshotAr: true, priceSnapshotYer: true, createdAt: true },
        })
      : await this.prisma.customerComparisonItem.findMany({
          where: { customerId }, orderBy: { seq: 'asc' },
          select: { productId: true, nameSnapshotAr: true, createdAt: true },
        });
    const items = [];
    for (const row of rows) {
      try {
        const product = await this.publicProduct(this.prisma, row.productId);
        const [rating] = await this.prisma.productReview.groupBy({
          by: ['productId'],
          where: { productId: row.productId, status: 'published' },
          _avg: { rating: true }, _count: { _all: true },
        });
        items.push({
          ...this.summarize(product),
          ratingAverage: rating?._avg.rating ? Math.round(rating._avg.rating * 10) / 10 : null,
          ratingCount: rating?._count._all ?? 0,
          ...('priceSnapshotYer' in row ? { priceSnapshotYer: row.priceSnapshotYer } : {}),
          savedAt: row.createdAt.toISOString(),
        });
      } catch {
        // أُخفي بعد الحفظ: لقطة الاسم فقط، بلا أي بيانات حالية.
        items.push({
          available: false as const,
          productId: row.productId,
          nameAr: row.nameSnapshotAr,
          savedAt: row.createdAt.toISOString(),
        });
      }
    }
    // الدفعة 55: مفضلة/مقارنة تعلن إغلاق المتجر المؤقت للمتاح فقط.
    const closures = await loadPublicClosures(
      this.prisma as never,
      items.flatMap((i) => (i.available ? [i.seller.id] : [])),
    );
    for (const item of items) {
      if (item.available) {
        (item.seller as { closure?: unknown }).closure =
          closures.get(item.seller.id) ?? null;
      }
    }
    return items;
  }

  async listFavorites(user: AuthPrincipal) {
    return { items: await this.present(user.userId, 'favorite'), max: MAX_FAVORITES };
  }

  async addFavorite(user: AuthPrincipal, body: unknown) {
    const productId = this.productIdOf(body);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorites:' + user.userId}))`;
      const product = await this.publicProduct(tx, productId);
      const existing = await tx.customerFavorite.findUnique({
        where: { customerId_productId: { customerId: user.userId, productId: product.id } },
      });
      if (existing) return; // إضافة مكررة/متزامنة: نتيجة واحدة بلا خطأ.
      const count = await tx.customerFavorite.count({ where: { customerId: user.userId } });
      if (count >= MAX_FAVORITES) {
        throw bad('FAVORITES_FULL', `المفضلة ممتلئة (الحد ${MAX_FAVORITES})`,
          `Favorites are full (max ${MAX_FAVORITES})`, HttpStatus.CONFLICT);
      }
      const summary = this.summarize(product);
      await tx.customerFavorite.create({
        data: {
          customerId: user.userId, productId: product.id,
          nameSnapshotAr: product.nameAr, priceSnapshotYer: summary.minPriceYer,
        },
      });
    });
    return this.listFavorites(user);
  }

  async removeFavorite(user: AuthPrincipal, productId: string) {
    // حذف معزول بالعميل: حذف منتج غيره لا يمسّ قائمته، وغيابه نجاح صامت.
    await this.prisma.customerFavorite.deleteMany({
      where: { customerId: user.userId, productId },
    });
    return this.listFavorites(user);
  }

  /**
   * الدفعة 92: مسح مفضلة العميل كلها. العميل وحده
   * لمفضلته (أدوار خاطئة 403 بالمتحكم، بلا دخول 401)،
   * جسم صارم فارغ، ومسح فارغ عدم تكرار alreadyApplied
   * بلا أثر وبلا تدقيق ثانٍ، ومسح فعلي بتدقيق
   * favorites_cleared بعدّاد المحذوف. لا مساس بقوائم
   * محفوظة أو سلة أو مقارنة. قفل مفضلة العميل نفسه
   * (مع الإضافة والنسخ 89) يسلسل المسح المتزامن،
   * وفشل منتصف المعاملة rollback للمسح وتدقيقه.
   */
  async clearFavorites(user: AuthPrincipal, body: unknown) {
    if (body !== undefined && body !== null) {
      if (typeof body !== 'object' || Array.isArray(body)) {
        throw bad('INVALID_BODY', 'جسم الطلب غير صالح', 'Invalid request body');
      }
      for (const key of Object.keys(body as Record<string, unknown>)) {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`, `Unknown field: ${key}`);
      }
    }
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'favorites:' + user.userId}))`;
      const clearedCount = await tx.customerFavorite.count({
        where: { customerId: user.userId },
      });
      if (clearedCount === 0) {
        return { clearedCount: 0, alreadyApplied: true };
      }
      await tx.customerFavorite.deleteMany({
        where: { customerId: user.userId },
      });
      await tx.customerSavedListOperation.create({
        data: {
          id: randomUUID(), customerId: user.userId,
          listIdSnapshot: null, action: 'favorites_cleared',
          idempotencyKey: null,
          requestHash: createHash('sha256')
            .update(JSON.stringify({
              action: 'favorites_cleared', customerId: user.userId,
              clearedCount, at: now.toISOString(),
            })).digest('hex'),
          result: { clearedCount } as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return { clearedCount, alreadyApplied: false };
    });
    return {
      ...outcome, items: [], max: MAX_FAVORITES,
    };
  }

  async listCompare(user: AuthPrincipal) {
    const items = await this.present(user.userId, 'compare');
    // خصائص المتغيرات للمقارنة جنباً إلى جنب (منشورة فقط).
    const availableIds = items.filter((i) => i.available).map((i) => i.productId);
    const variants = availableIds.length
      ? await this.prisma.productVariant.findMany({
          where: { productId: { in: availableIds }, deletedAt: null, isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: { productId: true, nameAr: true, nameEn: true, attributes: true, stock: true, priceDeltaYer: true },
        })
      : [];
    const products = availableIds.length
      ? await this.prisma.product.findMany({
          where: { id: { in: availableIds } },
          select: { id: true, priceYer: true, descriptionAr: true, descriptionEn: true, categoryId: true },
        })
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));
    return {
      items: items.map((item) => item.available ? {
        ...item,
        descriptionAr: byId.get(item.productId)?.descriptionAr,
        descriptionEn: byId.get(item.productId)?.descriptionEn,
        categoryId: byId.get(item.productId)?.categoryId,
        variants: variants.filter((v) => v.productId === item.productId).map((v) => ({
          nameAr: v.nameAr, nameEn: v.nameEn,
          attributes: (v.attributes ?? {}) as Record<string, string>,
          stock: v.stock,
          unitPriceYer: (byId.get(item.productId)?.priceYer ?? 0) + v.priceDeltaYer,
        })),
      } : item),
      max: MAX_COMPARE,
    };
  }

  async addCompare(user: AuthPrincipal, body: unknown) {
    const productId = this.productIdOf(body);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + user.userId}))`;
      const product = await this.publicProduct(tx, productId);
      const existing = await tx.customerComparisonItem.findUnique({
        where: { customerId_productId: { customerId: user.userId, productId: product.id } },
      });
      if (existing) return;
      const count = await tx.customerComparisonItem.count({ where: { customerId: user.userId } });
      if (count >= MAX_COMPARE) {
        throw bad('COMPARE_FULL', `المقارنة ممتلئة (الحد ${MAX_COMPARE} منتجات)، احذف منتجاً أولاً`,
          `Comparison is full (max ${MAX_COMPARE} products)`, HttpStatus.CONFLICT);
      }
      await tx.customerComparisonItem.create({
        data: { customerId: user.userId, productId: product.id, nameSnapshotAr: product.nameAr },
      });
    });
    return this.listCompare(user);
  }

  async removeCompare(user: AuthPrincipal, productId: string) {
    // قفل المقارنة نفسه (إضافة/نسخ 98) فيتسلسل الحذف معهما.
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + user.userId}))`;
      await tx.customerComparisonItem.deleteMany({
        where: { customerId: user.userId, productId },
      });
    });
    return this.listCompare(user);
  }

  async clearCompare(user: AuthPrincipal) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'compare:' + user.userId}))`;
      await tx.customerComparisonItem.deleteMany({
        where: { customerId: user.userId },
      });
    });
    return this.listCompare(user);
  }
}
