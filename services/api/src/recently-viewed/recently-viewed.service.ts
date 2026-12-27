import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthPrincipal } from '../auth/auth.types';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { ImageSigningService } from '../product-images/image-signing';
import { loadPublicClosures } from '../seller-closure/closure-shared';

/**
 * الدفعة 68: «شاهدته مؤخراً» لعميل مسجل وحده بعزل حساب
 * صارم وخصوصية صريحة: تسجيل مشاهدة منتج عام فقط من واجهة
 * المتجر بعد فتح صفحته، حد 50 منتجاً يُقصّ أقدمها ذرياً،
 * إعادة مشاهدة تنقل للأمام وتزيد عدّاداً بلا صف ثانٍ،
 * إيقاف تسجيل اختياري لا يمسح القائم، ومسح كلي وحذف عنصر
 * بيد العميل. منتج أُخفي/أُرشف أو بائع موقوف يظهر بلقطة
 * الاسم فقط بلا سعر/مخزون/بائع حالي. لا تتبع لزائر ولا
 * بيع بيانات ولا ترتيب مدفوع ولا تدقيق لكل مشاهدة؛ تدقيق
 * الخصوصية للإيقاف/الاستئناف/المسح بلا معرّفات منتجات.
 */
export const MAX_RECENTLY_VIEWED = 50;

function bad(code: string, ar: string, en: string,
  status = HttpStatus.BAD_REQUEST) {
  return bilingualError(status, code, ar, en);
}

@Injectable()
export class RecentlyViewedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signing: ImageSigningService,
  ) {}

  private productIdOf(body: unknown): string {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'productId') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    const id = typeof dto.productId === 'string' ? dto.productId.trim() : '';
    if (!id || id.length > 128) {
      throw bad('PRODUCT_REQUIRED', 'المنتج مطلوب', 'Product is required');
    }
    return id;
  }

  /** منتج عام فقط: منشور غير محذوف/مؤرشف وبائع نشط وتصنيف منشور. */
  private async publicProduct(
    tx: Prisma.TransactionClient | PrismaService,
    idOrSlug: string,
  ) {
    const include = {
      seller: {
        select: {
          id: true, slug: true, nameAr: true, nameEn: true,
          status: true, cityAr: true, cityEn: true,
          governorateCode: true, districtCode: true, isDemo: true,
        },
      },
      category: { select: { status: true } },
      variants: {
        where: { deletedAt: null, isActive: true },
        select: { priceDeltaYer: true, stock: true },
      },
      images: {
        where: { status: 'ready' },
        orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }],
        take: 1,
      },
    };
    let row = await tx.product.findUnique({
      where: { id: idOrSlug }, include,
    });
    if (!row) {
      row = await tx.product.findUnique({
        where: { slug: idOrSlug }, include,
      });
    }
    if (!row || row.status !== 'published' || row.deletedAt
      || row.archivedAt || row.seller.status !== 'active'
      || row.category.status !== 'published') {
      throw bad('PRODUCT_NOT_FOUND', 'المنتج غير موجود',
        'Product not found', HttpStatus.NOT_FOUND);
    }
    return row;
  }

  async list(user: AuthPrincipal) {
    const [rows, preference] = await Promise.all([
      this.prisma.customerRecentlyViewed.findMany({
        where: { customerId: user.userId },
        orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
        take: MAX_RECENTLY_VIEWED,
      }),
      this.prisma.customerRecentlyViewedPreference.findUnique({
        where: { customerId: user.userId },
        select: { isPaused: true },
      }),
    ]);
    const items = [];
    for (const row of rows) {
      try {
        const product = await this.publicProduct(
          this.prisma, row.productId);
        const prices = product.variants.map(
          (v) => product.priceYer + v.priceDeltaYer);
        const stock = product.variants.reduce(
          (sum, v) => sum + Math.max(0, v.stock), 0);
        const [rating] = await this.prisma.productReview.groupBy({
          by: ['productId'],
          where: { productId: row.productId, status: 'published' },
          _avg: { rating: true }, _count: { _all: true },
        });
        const image = product.images[0];
        const uploaded = !!image?.mimeType && !!image.storageKey;
        items.push({
          available: true as const,
          productId: product.id,
          slug: product.slug ?? undefined,
          nameAr: product.nameAr,
          nameEn: product.nameEn,
          minPriceYer: prices.length ? Math.min(...prices) : null,
          totalStock: stock,
          inStock: stock > 0,
          isDemo: product.isDemo,
          ratingAverage: rating?._avg.rating
            ? Math.round(rating._avg.rating * 10) / 10 : null,
          ratingCount: rating?._count._all ?? 0,
          seller: {
            id: product.seller.id,
            slug: product.seller.slug ?? undefined,
            nameAr: product.seller.nameAr,
            nameEn: product.seller.nameEn,
            cityAr: product.seller.cityAr,
            cityEn: product.seller.cityEn,
            governorateCode: product.seller.governorateCode,
            districtCode: product.seller.districtCode ?? undefined,
            isDemo: product.seller.isDemo,
          },
          imageUrl: image
            ? uploaded
              ? this.signing.viewUrl({
                  imageId: image.id, sellerId: image.sellerId,
                  productId: image.productId, variant: 'thumb',
                  audience: 'public',
                })
              : image.url ?? undefined
            : undefined,
          viewCount: row.viewCount,
          lastViewedAt: row.lastViewedAt.toISOString(),
        });
      } catch {
        items.push({
          available: false as const,
          productId: row.productId,
          nameAr: row.productNameAr,
          nameEn: row.productNameEn,
          viewCount: row.viewCount,
          lastViewedAt: row.lastViewedAt.toISOString(),
        });
      }
    }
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
    return {
      items,
      max: MAX_RECENTLY_VIEWED,
      isPaused: preference?.isPaused ?? false,
      noteAr:
        'قائمتك خاصة بك وحدك؛ أوقف التسجيل أو امسحها متى '
        + 'شئت، ولا تتبع للزوار ولا بيع بيانات.',
      noteEn:
        'Your list is private to you; pause recording or '
        + 'clear it any time. No guest tracking and no data sale.',
    };
  }

  async record(user: AuthPrincipal, body: unknown) {
    const productId = this.productIdOf(body);
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'recently-viewed:' + user.userId}))`;
      const preference = await tx.customerRecentlyViewedPreference
        .findUnique({
          where: { customerId: user.userId },
          select: { isPaused: true },
        });
      if (preference?.isPaused) {
        return { recorded: false, paused: true, productId: null };
      }
      const product = await this.publicProduct(tx, productId);
      const now = new Date();
      const row = await tx.customerRecentlyViewed.upsert({
        where: {
          customerId_productId: {
            customerId: user.userId, productId: product.id,
          },
        },
        create: {
          customerId: user.userId,
          productId: product.id,
          productNameAr: product.nameAr,
          productNameEn: product.nameEn,
          viewCount: 1,
          firstViewedAt: now,
          lastViewedAt: now,
        },
        update: {
          productNameAr: product.nameAr,
          productNameEn: product.nameEn,
          viewCount: { increment: 1 },
          lastViewedAt: now,
        },
      });
      // قصّ الأقدم فوق الحد داخل المعاملة نفسها وتحت القفل.
      const excess = await tx.customerRecentlyViewed.findMany({
        where: { customerId: user.userId },
        orderBy: [{ lastViewedAt: 'desc' }, { seq: 'desc' }],
        skip: MAX_RECENTLY_VIEWED,
        select: { productId: true },
      });
      if (excess.length > 0) {
        await tx.customerRecentlyViewed.deleteMany({
          where: {
            customerId: user.userId,
            productId: { in: excess.map((e) => e.productId) },
          },
        });
      }
      return {
        recorded: true,
        paused: false,
        productId: product.id,
        viewCount: row.viewCount,
        lastViewedAt: row.lastViewedAt.toISOString(),
        max: MAX_RECENTLY_VIEWED,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
    return result;
  }

  async remove(user: AuthPrincipal, productId: string) {
    if (!productId || productId.length > 128) {
      throw bad('PRODUCT_NOT_FOUND', 'المنتج غير موجود',
        'Product not found', HttpStatus.NOT_FOUND);
    }
    // حذف معزول بالعميل وعدم تكرار آمن؛ يقبل معرّفاً أو رابطاً.
    const product = await this.prisma.product.findFirst({
      where: { OR: [{ id: productId }, { slug: productId }] },
      select: { id: true },
    });
    const deleted = product
      ? await this.prisma.customerRecentlyViewed.deleteMany({
          where: { customerId: user.userId, productId: product.id },
        })
      : { count: 0 };
    return {
      productId: product?.id ?? productId,
      removed: deleted.count > 0,
      alreadyRemoved: deleted.count === 0,
    };
  }

  async clear(user: AuthPrincipal) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'recently-viewed:' + user.userId}))`;
      const deleted = await tx.customerRecentlyViewed.deleteMany({
        where: { customerId: user.userId },
      });
      if (deleted.count > 0) {
        await tx.customerRecentlyViewedAuditLog.create({
          data: {
            id: `rview-${randomUUID()}`,
            customerId: user.userId,
            action: 'recently_viewed_cleared',
            itemCount: deleted.count,
          },
        });
      }
      return {
        cleared: deleted.count,
        alreadyEmpty: deleted.count === 0,
      };
    }, { maxWait: 30_000, timeout: 30_000 });
  }

  async setPaused(user: AuthPrincipal, body: unknown) {
    const dto = (body && typeof body === 'object' && !Array.isArray(body)
      ? body : {}) as Record<string, unknown>;
    for (const key of Object.keys(dto)) {
      if (key !== 'isPaused') {
        throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
          `Unknown field: ${key}`);
      }
    }
    if (typeof dto.isPaused !== 'boolean') {
      throw bad('INVALID_PAUSED_FLAG',
        'قيمة إيقاف التسجيل منطقية مطلوبة',
        'A boolean paused value is required');
    }
    const isPaused = dto.isPaused;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'recently-viewed:' + user.userId}))`;
      const existing = await tx.customerRecentlyViewedPreference
        .findUnique({ where: { customerId: user.userId } });
      if ((existing?.isPaused ?? false) === isPaused) {
        return { isPaused, alreadyApplied: true };
      }
      await tx.customerRecentlyViewedPreference.upsert({
        where: { customerId: user.userId },
        create: { customerId: user.userId, isPaused },
        update: { isPaused, version: { increment: 1 } },
      });
      await tx.customerRecentlyViewedAuditLog.create({
        data: {
          id: `rview-${randomUUID()}`,
          customerId: user.userId,
          action: isPaused
            ? 'recently_viewed_paused' : 'recently_viewed_resumed',
          itemCount: 0,
        },
      });
      return { isPaused, alreadyApplied: false };
    }, { maxWait: 30_000, timeout: 30_000 });
  }
}
