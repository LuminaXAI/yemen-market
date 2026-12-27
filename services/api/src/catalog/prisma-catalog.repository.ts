import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { bilingualError } from '../common/errors';
import { PrismaService } from '../database/prisma.service';
import { ImageSigningService } from '../product-images/image-signing';
import {
  CatalogRepository,
  duplicateProductSkuError,
  duplicateVariantSkuError,
  productChangedError,
  StockChangeResult,
} from './catalog.repository';
import {
  CatalogSearchQuery,
  compareCatalogProducts,
  correctToken,
  normalizeText,
  rankingCriteriaAr,
  slugifyProduct,
} from './catalog.search';
import {
  captureFavoriteStockBefore,
  enqueueFavoriteAlerts,
  enqueueFavoriteBackInStockTransitions,
} from '../discovery/favorite-alerts';
import { applyStockAlertTransitions } from '../inventory/stock-alerts';
import { loadPublicClosures } from '../seller-closure/closure-shared';
import { claimFirstPublishAndNotifyFollowers } from '../store-follows/first-publish';
import { evaluateSavedListPriceDrops } from '../saved-lists/price-drop-alerts';
import {
  AppliedSynonym,
  Category,
  CategoryPage,
  CategoryStatus,
  Product,
  ProductAuditEntry,
  ProductImage,
  ProductStatus,
  ProductVariant,
  SearchProductsResult,
  SearchSuggestion,
  Seller,
  SellerStorefront,
  StockReference,
} from './catalog.types';

/**
 * قراءة وكتابة الكتالوج من PostgreSQL عبر Prisma بنفس عقد API
 * (DB-7: المسار الوحيد): إنشاء/تعديل/حالات منتجات البائع وإشراف
 * الإدارة وتدقيقها وحجز/تحرير المخزون كلها في القاعدة بمعاملات
 * ذرية، فمنتج يُنشأ هنا يظهر فوراً في القراءة العامة والمتجر ويبقى
 * بعد إعادة التشغيل.
 */

const productInclude = {
  variants: {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  },
  images: {
    where: { status: 'ready' },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  },
  tags: { orderBy: [{ sortOrder: 'asc' }, { tag: 'asc' }] },
} satisfies Prisma.ProductInclude;

type ProductRow = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

function toVariant(row: ProductRow['variants'][number]): ProductVariant {
  return {
    id: row.id,
    isActive: row.isActive,
    sku: row.sku,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    priceDeltaYer: row.priceDeltaYer,
    stock: row.stock,
    lowStockThreshold: row.lowStockThreshold,
    attributes: (row.attributes ?? {}) as Record<string, string>,
  };
}

function toImage(
  row: ProductRow['images'][number],
  signing: ImageSigningService,
  audience: 'public' | 'preview',
): ProductImage {
  const uploaded = !!row.mimeType && !!row.storageKey;
  const signed = (variant: 'original' | 'thumb' | 'medium' | 'large') =>
    signing.viewUrl({
      imageId: row.id, sellerId: row.sellerId, productId: row.productId,
      variant, audience,
    });
  return {
    id: row.id,
    ...(uploaded
      ? {
          url: signed('original'),
          variants: {
            thumb: signed('thumb'), medium: signed('medium'), large: signed('large'),
          },
        }
      : row.url
        ? { url: row.url }
        : {}),
    ...(!uploaded && row.storageKey ? { storageKey: row.storageKey } : {}),
    ...(row.altAr ? { altAr: row.altAr } : {}),
    ...(row.altEn ? { altEn: row.altEn } : {}),
    status: row.status as ProductImage['status'],
    ...(row.mimeType ? { mimeType: row.mimeType } : {}),
    ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
    ...(row.width !== null ? { width: row.width } : {}),
    ...(row.height !== null ? { height: row.height } : {}),
    sortOrder: row.sortOrder,
    isDemo: row.isDemo,
  };
}

function toProduct(
  row: ProductRow,
  signing: ImageSigningService,
  audience: 'public' | 'preview' = 'preview',
): Product {
  return {
    id: row.id,
    slug: row.slug ?? undefined,
    status: row.status as ProductStatus,
    ...(row.suspendedBy
      ? { suspendedBy: row.suspendedBy as 'seller' | 'admin' }
      : {}),
    ...(row.suspensionReasonAr
      ? { suspensionReasonAr: row.suspensionReasonAr }
      : {}),
    ...(row.suspensionReasonEn
      ? { suspensionReasonEn: row.suspensionReasonEn }
      : {}),
    images: row.images.map((img) => toImage(img, signing, audience)),
    lowStockThreshold: row.lowStockThreshold,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    sku: row.sku,
    categoryId: row.categoryId,
    sellerId: row.sellerId,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    descriptionAr: row.descriptionAr,
    descriptionEn: row.descriptionEn,
    priceYer: row.priceYer,
    variants: row.variants.map(toVariant),
    ratingAverage: null,
    ratingCount: 0,
    tags: row.tags.map((t) => t.tag),
    isDemo: row.isDemo,
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

@Injectable()
export class PrismaCatalogRepository implements CatalogRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signing: ImageSigningService,
  ) {}

  /** تصنيفات منشورة فقط (الدفعة 38) بمسار شجرة وعدّ منتجات يشمل الأحفاد. */
  async listCategories(): Promise<Category[]> {
    const rows = await this.prisma.category.findMany({
      where: { status: 'published' },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const counts = await this.prisma.product.groupBy({
      by: ['categoryId'],
      where: {
        status: 'published', deletedAt: null, archivedAt: null,
        seller: { status: 'active' },
      },
      _count: { _all: true },
    });
    const direct = new Map(counts.map((c) => [c.categoryId, c._count._all]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const childrenOf = new Map<string, string[]>();
    for (const row of rows) {
      if (row.parentId && byId.has(row.parentId)) {
        childrenOf.set(row.parentId, [...(childrenOf.get(row.parentId) ?? []), row.id]);
      }
    }
    const subtreeCount = (id: string, seen = new Set<string>()): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      return (direct.get(id) ?? 0)
        + (childrenOf.get(id) ?? []).reduce((sum, child) => sum + subtreeCount(child, seen), 0);
    };
    const pathOf = (id: string): { names: string[]; namesEn: string[]; slugs: string[]; depth: number } => {
      const names: string[] = [];
      const namesEn: string[] = [];
      const slugs: string[] = [];
      let current = byId.get(id);
      const seen = new Set<string>();
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        names.unshift(current.nameAr);
        // الدفعة 51: مسار إنجليزي من nameEn الفعلي، وعنصر فارغ يرجع لعربيه.
        namesEn.unshift(current.nameEn?.trim() ? current.nameEn : current.nameAr);
        slugs.unshift(current.slug);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      return { names, namesEn, slugs, depth: names.length - 1 };
    };
    // ترتيب شجري: جذر ثم أحفاده بترتيب sortOrder، حتى تعرض الواجهة مسافة بادئة.
    const ordered: typeof rows = [];
    const visit = (parentId: string | null, seen: Set<string>) => {
      for (const row of rows.filter((r) => (r.parentId && byId.has(r.parentId) ? r.parentId : null) === parentId)) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        ordered.push(row);
        visit(row.id, seen);
      }
    };
    visit(null, new Set());
    for (const row of rows) if (!ordered.includes(row)) ordered.push(row);
    return ordered.map((row) => {
      const path = pathOf(row.id);
      return {
        id: row.id, slug: row.slug, nameAr: row.nameAr, nameEn: row.nameEn,
        isDemo: row.isDemo,
        parentId: row.parentId && byId.has(row.parentId) ? row.parentId : null,
        status: row.status as CategoryStatus,
        ...(row.descriptionAr ? { descriptionAr: row.descriptionAr } : {}),
        ...(row.descriptionEn ? { descriptionEn: row.descriptionEn } : {}),
        ...(row.seoTitleAr ? { seoTitleAr: row.seoTitleAr } : {}),
        ...(row.seoDescriptionAr ? { seoDescriptionAr: row.seoDescriptionAr } : {}),
        sellerSelectable: row.sellerSelectable,
        sortOrder: row.sortOrder, version: row.version,
        depth: path.depth, pathAr: path.names, pathEn: path.namesEn, pathSlugs: path.slugs,
        childCount: (childrenOf.get(row.id) ?? []).length,
        productCount: subtreeCount(row.id),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  /** صفحة تصنيف SEO: منشور فقط، وأسلاف منشورون وأبناء منشورون مباشرون. */
  async getCategoryPage(slug: string): Promise<CategoryPage | null> {
    const categories = await this.listCategories();
    const category = categories.find((c) => c.slug === slug || c.id === slug);
    if (!category) return null;
    const byId = new Map(categories.map((c) => [c.id, c]));
    const ancestors: Category[] = [];
    let current = category.parentId ? byId.get(category.parentId) : undefined;
    const seen = new Set<string>([category.id]);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      ancestors.unshift(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    const children = categories.filter((c) => c.parentId === category.id);
    return {
      category,
      ancestors,
      children,
      productCount: category.productCount ?? 0,
      seo: {
        titleAr: category.seoTitleAr
          ?? `${category.nameAr} في اليمن — متجر اليمن`,
        descriptionAr: category.seoDescriptionAr
          ?? category.descriptionAr
          ?? `تصفح منتجات ${category.nameAr} من بائعين محليين في اليمن، دفع عند الاستلام وتوصيل داخل اليمن.${category.isDemo ? ' تصنيف تجريبي قبل الإطلاق الحقيقي.' : ''}`,
        // الدفعة 51: SEO إنجليزي مشتق من nameEn/descriptionEn
        // الفعليين فقط؛ غيابهما يعني fallback عربي في الواجهة.
        ...(category.nameEn?.trim()
          ? { titleEn: `${category.nameEn} in Yemen — Yemen Market` } : {}),
        ...(category.descriptionEn?.trim()
          ? { descriptionEn: category.descriptionEn }
          : category.nameEn?.trim()
            ? { descriptionEn: `Browse ${category.nameEn} products from local sellers in Yemen, cash on delivery and delivery inside Yemen.${category.isDemo ? ' Demo category before the real launch.' : ''}` }
            : {}),
        canonicalPath: `/categories/${category.slug}`,
      },
    };
  }

  /** مفردات فعلية للتصحيح الإملائي: أسماء ووسوم وتصنيفات منشورة ومرادفات نشطة. */
  private async searchVocabulary(): Promise<string[]> {
    const [products, tags, categories, synonyms] = await Promise.all([
      this.prisma.product.findMany({
        where: { status: 'published', deletedAt: null, archivedAt: null, seller: { status: 'active' } },
        select: { nameAr: true }, take: 2000,
      }),
      this.prisma.productTag.findMany({ select: { tag: true }, take: 2000 }),
      this.prisma.category.findMany({
        where: { status: 'published' }, select: { nameAr: true },
      }),
      this.prisma.searchSynonym.findMany({
        where: { isActive: true },
        select: { termAr: true, expansionAr: true },
      }),
    ]);
    const words = new Set<string>();
    const add = (text: string) => {
      for (const word of normalizeText(text).split(/[^\p{L}\p{N}]+/u)) {
        if (word.length >= 3) words.add(word);
      }
    };
    products.forEach((r) => add(r.nameAr));
    tags.forEach((r) => add(r.tag));
    categories.forEach((r) => add(r.nameAr));
    synonyms.forEach((r) => { add(r.termAr); add(r.expansionAr); });
    return [...words];
  }

  /** مرادفات نشطة تطابق عبارة البحث أو كلماتها، معلنة في الاستجابة. */
  private async appliedSynonyms(
    normalizedQuery: string,
  ): Promise<{ applied: AppliedSynonym[]; expansions: string[] }> {
    if (!normalizedQuery) return { applied: [], expansions: [] };
    const rows = await this.prisma.searchSynonym.findMany({
      where: { isActive: true },
      orderBy: [{ normalizedTerm: 'asc' }],
    });
    const tokens = new Set(normalizedQuery.split(/\s+/).filter(Boolean));
    const applied: AppliedSynonym[] = [];
    const expansions: string[] = [];
    for (const row of rows) {
      if (normalizedQuery === row.normalizedTerm
        || normalizedQuery.includes(row.normalizedTerm)
        || tokens.has(row.normalizedTerm)) {
        applied.push({ termAr: row.termAr, expansionAr: row.expansionAr });
        expansions.push(row.normalizedExpansion);
      }
    }
    return { applied, expansions };
  }

  async listSellers(): Promise<Seller[]> {
    const rows = await this.prisma.seller.findMany({
      where: { status: 'active' },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        nameAr: true,
        nameEn: true,
        slug: true,
        status: true,
        governorateCode: true,
        districtCode: true,
        descriptionAr: true,
        descriptionEn: true,
        categoryId: true,
        cityAr: true,
        cityEn: true,
        isDemo: true,
      },
    });
    const closures = await loadPublicClosures(
      this.prisma as never, rows.map((r) => r.id),
    );
    return rows.map((row) => ({
      ...row,
      slug: row.slug ?? undefined,
      districtCode: row.districtCode ?? undefined,
      descriptionAr: row.descriptionAr ?? undefined,
      descriptionEn: row.descriptionEn ?? undefined,
      categoryId: row.categoryId ?? undefined,
      status: row.status as Seller['status'],
      closure: closures.get(row.id) ?? null,
    }));
  }

  async getSellerStatus(
    sellerId: string,
  ): Promise<'active' | 'suspended' | null> {
    const row = await this.prisma.seller.findUnique({
      where: { id: sellerId },
      select: { status: true },
    });
    return row ? (row.status as 'active' | 'suspended') : null;
  }

  /** متوسط وعدد المراجعات المنشورة فقط، مجمّعة من القاعدة. */
  private async attachRatings(products: Product[]): Promise<Product[]> {
    if (products.length === 0) return products;
    const grouped = await this.prisma.productReview.groupBy({
      by: ['productId'],
      where: { productId: { in: products.map((p) => p.id) }, status: 'published' },
      _avg: { rating: true },
      _count: { _all: true },
    });
    const byId = new Map(grouped.map((g) => [g.productId, g]));
    for (const product of products) {
      const row = byId.get(product.id);
      product.ratingCount = row?._count._all ?? 0;
      product.ratingAverage = row?._avg.rating
        ? Math.round(row._avg.rating * 10) / 10 : null;
    }
    return products;
  }

  async listProducts(
    opts?: { imageAudience?: 'public' | 'preview' },
  ): Promise<Product[]> {
    const rows = await this.prisma.product.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: productInclude,
    });
    return this.attachRatings(
      rows.map((r) => toProduct(r, this.signing, opts?.imageAudience)));
  }

  async findProductById(
    id: string,
    opts?: { imageAudience?: 'public' | 'preview' },
  ): Promise<Product | null> {
    let row = await this.prisma.product.findUnique({
      where: { id },
      include: productInclude,
    });
    if (!row) {
      // رابط نظيف قابل للمشاركة (الدفعة 17): slug بعد المعرّف الدقيق.
      row = await this.prisma.product.findUnique({
        where: { slug: id },
        include: productInclude,
      });
    }
    if (!row) return null;
    const [product] = await this.attachRatings(
      [toProduct(row, this.signing, opts?.imageAudience)]);
    return product;
  }

  /**
   * بحث SQL متقدم (الدفعة 17): منشور وبائع نشط فقط فرضاً خادمياً،
   * نص عربي مطبّع، فلاتر تصنيف/بائع/محافظة/مديرية/سعر/توفر/تقييم،
   * ترتيب صلة/سعر/اسم/تقييم/أحدث، صفحات، وعدّادات فلاتر كل بُعد
   * بلا فلتره هو. السعر والتوفر على متغيرات نشطة غير محذوفة فقط.
   */
  async searchProducts(
    query: CatalogSearchQuery,
  ): Promise<SearchProductsResult> {
    const dataScope = query.dataScope ?? 'all';
    const { applied, expansions } = await this.appliedSynonyms(query.normalizedQuery);
    const minPrice = Prisma.sql`(
      SELECT MIN(p.price_yer + v.price_delta_yer)
      FROM product_variants v
      WHERE v.product_id = p.id AND v.deleted_at IS NULL AND v.is_active = true
    )`;
    const ratingAvg = Prisma.sql`(
      SELECT AVG(r.rating)::float FROM product_reviews r
      WHERE r.product_id = p.id AND r.status = 'published'
    )`;
    const ratingCount = Prisma.sql`(
      SELECT COUNT(*)::int FROM product_reviews r
      WHERE r.product_id = p.id AND r.status = 'published'
    )`;
    // شرط نص لعبارة واحدة مطبّعة عبر الاسم والوصف والوسوم والمتغيرات.
    const textFor = (phrase: string) => {
      const like = `%${escapeLike(phrase)}%`;
      return Prisma.sql`(
        normalize_search_text(p.name_ar) LIKE ${like} ESCAPE '\'
        OR normalize_search_text(p.name_en) LIKE ${like} ESCAPE '\'
        OR normalize_search_text(p.description_ar) LIKE ${like} ESCAPE '\'
        OR normalize_search_text(p.description_en) LIKE ${like} ESCAPE '\'
        OR EXISTS (
          SELECT 1 FROM product_tags t
          WHERE t.product_id = p.id
            AND normalize_search_text(t.tag) LIKE ${like} ESCAPE '\'
        )
        OR EXISTS (
          SELECT 1 FROM product_variants v
          WHERE v.product_id = p.id AND v.deleted_at IS NULL AND v.is_active = true
            AND (normalize_search_text(v.name_ar) LIKE ${like} ESCAPE '\'
              OR normalize_search_text(v.name_en) LIKE ${like} ESCAPE '\')
        )
      )`;
    };
    const phrases = query.normalizedQuery
      ? [query.normalizedQuery, ...expansions.filter((e) => e !== query.normalizedQuery)]
      : [];
    const textCondition = phrases.length
      ? Prisma.sql`(${Prisma.join(phrases.map(textFor), ' OR ')})`
      : null;
    const like = query.normalizedQuery
      ? `%${escapeLike(query.normalizedQuery)}%` : null;
    const prefix = query.normalizedQuery
      ? `${escapeLike(query.normalizedQuery)}%` : null;
    const synonymRelevance = expansions.length
      ? Prisma.sql` + CASE WHEN ${Prisma.join(
          expansions.map((e) => Prisma.sql`normalize_search_text(p.name_ar) LIKE ${`%${escapeLike(e)}%`} ESCAPE '\'`),
          ' OR ',
        )} THEN 50 ELSE 0 END`
      : Prisma.sql``;
    const relevance = like ? Prisma.sql`(
      CASE WHEN normalize_search_text(p.name_ar) LIKE ${prefix} ESCAPE '\' THEN 100 ELSE 0 END
      + CASE WHEN normalize_search_text(p.name_ar) LIKE ${like} ESCAPE '\' THEN 60 ELSE 0 END
      ${synonymRelevance}
      + CASE WHEN normalize_search_text(p.name_en) LIKE ${like} ESCAPE '\' THEN 40 ELSE 0 END
      + CASE WHEN EXISTS (SELECT 1 FROM product_tags t WHERE t.product_id = p.id
          AND normalize_search_text(t.tag) LIKE ${like} ESCAPE '\') THEN 30 ELSE 0 END
      + CASE WHEN normalize_search_text(p.description_ar) LIKE ${like} ESCAPE '\' THEN 10 ELSE 0 END
    )` : Prisma.sql`0`;

    const buildConditions = (exclude?: 'category' | 'seller' | 'governorate' | 'district') => {
      const conditions: Prisma.Sql[] = [
        Prisma.sql`p.status = 'published'`,
        Prisma.sql`p.deleted_at IS NULL`,
        Prisma.sql`p.archived_at IS NULL`,
        Prisma.sql`s.status = 'active'`,
        // منتج تصنيف غير منشور لا يظهر عاماً (الدفعة 38).
        Prisma.sql`EXISTS (SELECT 1 FROM categories c
          WHERE c.id = p.category_id AND c.status = 'published')`,
      ];
      if (dataScope === 'demo') conditions.push(Prisma.sql`p.is_demo = true`);
      if (dataScope === 'real') conditions.push(Prisma.sql`p.is_demo = false`);
      if (query.categoryId && exclude !== 'category') {
        // فلتر تصنيف يشمل الأحفاد (شجرة الدفعة 38) بعبارة تكرارية.
        conditions.push(Prisma.sql`p.category_id IN (
          WITH RECURSIVE tree AS (
            SELECT id FROM categories
            WHERE (id = ${query.categoryId} OR slug = ${query.categoryId})
              AND status = 'published'
            UNION ALL
            SELECT c.id FROM categories c JOIN tree t ON c.parent_id = t.id
            WHERE c.status = 'published'
          ) SELECT id FROM tree
        )`);
      }
      if (query.sellerId && exclude !== 'seller') {
        conditions.push(Prisma.sql`p.seller_id = ${query.sellerId}`);
      }
      if (query.governorateCode && exclude !== 'governorate') {
        conditions.push(Prisma.sql`s.governorate_code = ${query.governorateCode}`);
      }
      // عدّاد المحافظات يستبعد المحافظة ومديريتها معاً وإلا انحصر بواحدة.
      if (query.districtCode && exclude !== 'governorate' && exclude !== 'district') {
        conditions.push(Prisma.sql`s.district_code = ${query.districtCode}`);
      }
      if (query.neighborhoodId && exclude !== 'governorate' && exclude !== 'district') {
        conditions.push(Prisma.sql`s.neighborhood_id = ${query.neighborhoodId}`);
      }
      if (textCondition) conditions.push(textCondition);
      if (query.inStockOnly) {
        conditions.push(Prisma.sql`EXISTS (
          SELECT 1 FROM product_variants v
          WHERE v.product_id = p.id AND v.deleted_at IS NULL
            AND v.is_active = true AND v.stock > 0
        )`);
      }
      if (query.minPriceYer !== undefined) {
        conditions.push(Prisma.sql`${minPrice} >= ${query.minPriceYer}`);
      }
      if (query.maxPriceYer !== undefined) {
        conditions.push(Prisma.sql`${minPrice} <= ${query.maxPriceYer}`);
      }
      if (query.minRating !== undefined) {
        conditions.push(Prisma.sql`${ratingAvg} >= ${query.minRating}`);
      }
      return conditions;
    };
    const fromWhere = (exclude?: 'category' | 'seller' | 'governorate' | 'district') => Prisma.sql`
      FROM products p JOIN sellers s ON s.id = p.seller_id
      WHERE ${Prisma.join(buildConditions(exclude), ' AND ')}`;

    const matches = await this.prisma.$queryRaw<{
      id: string; name_ar: string; min_price_yer: number | null;
      rating_avg: number | null; rating_count: number;
      created_at: Date; relevance: number;
    }[]>(Prisma.sql`
      SELECT p.id, p.name_ar, ${minPrice} AS min_price_yer,
        ${ratingAvg} AS rating_avg, ${ratingCount} AS rating_count,
        p.created_at, ${relevance} AS relevance
      ${fromWhere()}
    `);
    const sorted = matches
      .map((m) => ({
        id: m.id,
        nameAr: m.name_ar,
        minPriceYer: m.min_price_yer ?? Number.POSITIVE_INFINITY,
        ratingAverage: m.rating_avg,
        ratingCount: m.rating_count,
        createdAtMs: new Date(m.created_at).getTime(),
        relevance: m.relevance,
      }))
      .sort((a, b) => compareCatalogProducts(query.sort, a, b));

    const facet = async (
      exclude: 'category' | 'seller' | 'governorate' | 'district',
      column: Prisma.Sql,
    ) => {
      const rows = await this.prisma.$queryRaw<{ id: string; count: number }[]>(
        Prisma.sql`SELECT ${column} AS id, COUNT(*)::int AS count
          ${fromWhere(exclude)} AND ${column} IS NOT NULL
          GROUP BY ${column} ORDER BY count DESC, id ASC LIMIT 50`,
      );
      return rows;
    };
    const [categoryFacet, sellers, governorates, districts] = await Promise.all([
      facet('category', Prisma.sql`p.category_id`),
      facet('seller', Prisma.sql`p.seller_id`),
      facet('governorate', Prisma.sql`s.governorate_code`),
      facet('district', Prisma.sql`s.district_code`),
    ]);
    // عدّ تصنيف يشمل أحفاده: ترحيل عدّ المباشر إلى الأسلاف المنشورين.
    const publishedCategories = await this.listCategories();
    const parentOf = new Map(publishedCategories.map((c) => [c.id, c.parentId ?? null]));
    const rolled = new Map<string, number>();
    for (const row of categoryFacet) {
      let current: string | null = row.id;
      const seen = new Set<string>();
      while (current && parentOf.has(current) && !seen.has(current)) {
        seen.add(current);
        rolled.set(current, (rolled.get(current) ?? 0) + row.count);
        current = parentOf.get(current) ?? null;
      }
    }
    const facets = {
      categories: [...rolled.entries()]
        .map(([id, count]) => ({ id, count }))
        .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
        .slice(0, 50),
      sellers,
      governorates,
      districts,
    };

    const total = sorted.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);
    const start = (query.page - 1) * query.pageSize;
    const pageIds = sorted.slice(start, start + query.pageSize).map((m) => m.id);

    // شفافية ونتائج صفرية: تصحيح من مفردات فعلية واقتراحات وتصنيفات.
    let correctedQuery: string | undefined;
    let zeroResult: NonNullable<SearchProductsResult['meta']['search']>['zeroResult'];
    if (query.normalizedQuery) {
      const vocabulary = await this.searchVocabulary();
      const tokens = query.normalizedQuery.split(/\s+/).filter(Boolean);
      const correctedTokens = tokens.map((token) => {
        if (vocabulary.includes(token)) return token;
        return correctToken(token, vocabulary) ?? token;
      });
      const corrected = correctedTokens.join(' ');
      if (corrected !== query.normalizedQuery) correctedQuery = corrected;
      if (total === 0) {
        const suggestionQuery = correctedQuery ?? query.normalizedQuery;
        const suggestions = suggestionQuery.length >= 2
          ? await this.suggest(suggestionQuery, 8)
          : [];
        zeroResult = {
          messageAr: correctedQuery
            ? `لا نتائج لـ«${query.rawQuery ?? query.normalizedQuery}». هل تقصد «${correctedQuery}»؟`
            : 'لا نتائج مطابقة. جرّب كلمة أخرى أو تصفح التصنيفات أو خفّف الفلاتر.',
          ...(correctedQuery ? { correctedQuery } : {}),
          suggestions,
          categories: publishedCategories
            .filter((c) => (c.depth ?? 0) === 0)
            .slice(0, 8),
        };
      }
    }
    const searchMeta = {
      query: query.rawQuery ?? query.normalizedQuery,
      normalizedQuery: query.normalizedQuery,
      dataScope,
      appliedSynonyms: applied,
      ...(correctedQuery && total === 0 ? { correctedQuery } : {}),
      ranking: {
        sort: query.sort,
        criteriaAr: rankingCriteriaAr(query.sort, !!query.normalizedQuery),
      },
      ...(zeroResult ? { zeroResult } : {}),
    };

    if (pageIds.length === 0) {
      return {
        data: [],
        meta: {
          total, page: query.page, pageSize: query.pageSize, totalPages,
          facets, search: searchMeta,
        },
      };
    }
    const rows = await this.prisma.product.findMany({
      where: { id: { in: pageIds } },
      include: productInclude,
    });
    const byId = new Map(rows.map((r) => [r.id, toProduct(r, this.signing, 'public')]));
    const pageProducts = pageIds
      .map((id) => byId.get(id))
      .filter((prod): prod is Product => prod !== undefined);
    // الدفعة 55: بطاقات البحث تعلن إغلاق المتجر المؤقت بلا إخفاء منتج.
    const closures = await loadPublicClosures(
      this.prisma as never, pageProducts.map((p) => p.sellerId),
    );
    for (const prod of pageProducts) {
      prod.sellerClosure = closures.get(prod.sellerId) ?? null;
    }
    return {
      data: await this.attachRatings(pageProducts),
      meta: {
        total, page: query.page, pageSize: query.pageSize, totalPages,
        facets, search: searchMeta,
      },
    };
  }

  /** صفحة متجر عامة: نشط فقط، وبلا هاتف/اسم تواصل البائع أبداً. */
  async getSellerStorefront(slugOrId: string): Promise<SellerStorefront | null> {
    const select = {
      id: true, nameAr: true, nameEn: true, slug: true, status: true,
      governorateCode: true, districtCode: true, descriptionAr: true,
      descriptionEn: true, categoryId: true, cityAr: true, cityEn: true,
      isDemo: true,
    } as const;
    let row = await this.prisma.seller.findUnique({ where: { slug: slugOrId }, select });
    if (!row) row = await this.prisma.seller.findUnique({ where: { id: slugOrId }, select });
    if (!row || row.status !== 'active') return null;
    const [productCount, rating, categories, followerCount] = await Promise.all([
      this.prisma.product.count({
        where: { sellerId: row.id, status: 'published', deletedAt: null },
      }),
      this.prisma.productReview.aggregate({
        where: { sellerId: row.id, status: 'published' },
        _avg: { rating: true }, _count: { _all: true },
      }),
      this.prisma.product.groupBy({
        by: ['categoryId'],
        where: { sellerId: row.id, status: 'published', deletedAt: null },
      }),
      // الدفعة 60: عدد متابعين عام مجمل فقط.
      this.prisma.customerStoreFollow.count({ where: { sellerId: row.id } }),
    ]);
    const closures = await loadPublicClosures(this.prisma as never, [row.id]);
    return {
      seller: {
        ...row,
        slug: row.slug ?? undefined,
        districtCode: row.districtCode ?? undefined,
        descriptionAr: row.descriptionAr ?? undefined,
        descriptionEn: row.descriptionEn ?? undefined,
        categoryId: row.categoryId ?? undefined,
        status: row.status as Seller['status'],
        closure: closures.get(row.id) ?? null,
      },
      productCount,
      followerCount,
      ratingAverage: rating._avg.rating
        ? Math.round(rating._avg.rating * 10) / 10 : null,
      ratingCount: rating._count._all,
      categoryIds: categories.map((c) => c.categoryId),
    };
  }

  /**
   * اقتراحات أثناء الكتابة (الدفعة 38): منتجات منشورة وتصنيفات
   * منشورة وبائعون نشطون فقط، مع توسعة مرادفات معلنة وتصحيح
   * إملائي من مفردات فعلية عند غياب تطابق مباشر كافٍ.
   */
  async suggest(normalizedQuery: string, limit: number): Promise<SearchSuggestion[]> {
    const { applied, expansions } = await this.appliedSynonyms(normalizedQuery);
    const phrases = [normalizedQuery, ...expansions];
    const collect = async (
      phrase: string,
      matchedVia: SearchSuggestion['matchedVia'],
      matchedTermAr?: string,
    ): Promise<SearchSuggestion[]> => {
      const like = `%${escapeLike(phrase)}%`;
      const prefix = `${escapeLike(phrase)}%`;
      const [products, categories, sellers] = await Promise.all([
        this.prisma.$queryRaw<{
          id: string; slug: string | null; name_ar: string; name_en: string;
          is_demo: boolean; min_price_yer: number | null; seller_id: string;
        }[]>(Prisma.sql`
          WITH matched AS MATERIALIZED (
            SELECT p.id, p.slug, p.name_ar, p.name_en, p.is_demo, p.price_yer, p.seller_id
            FROM products p
            WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.archived_at IS NULL
              AND EXISTS (SELECT 1 FROM categories c
                WHERE c.id = p.category_id AND c.status = 'published')
              AND (normalize_search_text(p.name_ar) LIKE ${like} ESCAPE '\'
                OR normalize_search_text(p.name_en) LIKE ${like} ESCAPE '\'
                OR EXISTS (SELECT 1 FROM product_tags t WHERE t.product_id = p.id
                  AND normalize_search_text(t.tag) LIKE ${like} ESCAPE '\'))
            LIMIT 200
          )
          SELECT m.id, m.slug, m.name_ar, m.name_en, m.is_demo, m.seller_id,
            (SELECT MIN(m.price_yer + v.price_delta_yer) FROM product_variants v
             WHERE v.product_id = m.id AND v.deleted_at IS NULL AND v.is_active = true)
              AS min_price_yer
          FROM matched m JOIN sellers s ON s.id = m.seller_id AND s.status = 'active'
          ORDER BY CASE WHEN normalize_search_text(m.name_ar) LIKE ${prefix} ESCAPE '\'
            THEN 0 ELSE 1 END, m.name_ar ASC
          LIMIT ${limit}`),
        this.prisma.$queryRaw<{
          id: string; slug: string; name_ar: string; name_en: string; is_demo: boolean;
        }[]>(Prisma.sql`
          SELECT id, slug, name_ar, name_en, is_demo FROM categories
          WHERE status = 'published'
            AND (normalize_search_text(name_ar) LIKE ${like} ESCAPE '\'
              OR normalize_search_text(name_en) LIKE ${like} ESCAPE '\')
          ORDER BY name_ar ASC LIMIT 3`),
        this.prisma.$queryRaw<{
          id: string; slug: string | null; name_ar: string; name_en: string; is_demo: boolean;
        }[]>(Prisma.sql`
          SELECT id, slug, name_ar, name_en, is_demo FROM sellers
          WHERE status = 'active'
            AND (normalize_search_text(name_ar) LIKE ${like} ESCAPE '\'
              OR normalize_search_text(name_en) LIKE ${like} ESCAPE '\')
          ORDER BY name_ar ASC LIMIT 3`),
      ]);
      const tag = matchedVia === 'direct' ? {} : { matchedVia, matchedTermAr };
      const closures = await loadPublicClosures(this.prisma as never, [
        ...products.map((r) => r.seller_id),
        ...sellers.map((r) => r.id),
      ]);
      return [
        ...products.map((row): SearchSuggestion => ({
          type: 'product', id: row.id, slug: row.slug ?? undefined,
          nameAr: row.name_ar, nameEn: row.name_en,
          minPriceYer: row.min_price_yer, isDemo: row.is_demo,
          closure: closures.get(row.seller_id) ?? null, ...tag,
        })),
        ...categories.map((row): SearchSuggestion => ({
          type: 'category', id: row.id, slug: row.slug,
          nameAr: row.name_ar, nameEn: row.name_en, isDemo: row.is_demo, ...tag,
        })),
        ...sellers.map((row): SearchSuggestion => ({
          type: 'seller', id: row.id, slug: row.slug ?? undefined,
          nameAr: row.name_ar, nameEn: row.name_en, isDemo: row.is_demo,
          closure: closures.get(row.id) ?? null, ...tag,
        })),
      ];
    };
    const seen = new Set<string>();
    const out: SearchSuggestion[] = [];
    const pushAll = (items: SearchSuggestion[]) => {
      for (const item of items) {
        const key = `${item.type}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    };
    pushAll(await collect(phrases[0], 'direct'));
    for (let i = 0; i < expansions.length; i++) {
      pushAll(await collect(expansions[i], 'synonym', applied[i]?.termAr));
    }
    if (out.length === 0 && normalizedQuery.length >= 4) {
      const vocabulary = await this.searchVocabulary();
      const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
      const corrected = tokens
        .map((token) => vocabulary.includes(token)
          ? token
          : correctToken(token, vocabulary) ?? token)
        .join(' ');
      if (corrected !== normalizedQuery) {
        pushAll(await collect(corrected, 'correction', corrected));
      }
    }
    return out.slice(0, limit + 4);
  }

  async relatedProducts(product: Product, limit: number): Promise<Product[]> {
    const result = await this.searchProducts({
      normalizedQuery: '',
      categoryId: product.categoryId,
      sort: 'rating_desc',
      page: 1,
      pageSize: limit + 1,
    });
    return result.data.filter((prod) => prod.id !== product.id).slice(0, limit);
  }

  // ——— DB-3: كتابة منتجات البائع وإشراف الإدارة والمخزون ———

  async createProduct(
    product: Product,
    auditEntries: ProductAuditEntry[] = [],
  ): Promise<Product> {
    return this.writeProduct(product, auditEntries, true);
  }

  async saveProduct(
    product: Product,
    auditEntries: ProductAuditEntry[] = [],
  ): Promise<Product> {
    return this.writeProduct(product, auditEntries, false);
  }

  async appendProductAudit(entry: ProductAuditEntry): Promise<void> {
    await this.prisma.productAuditLog.create({ data: toAuditRow(entry) });
  }

  async listProductAudit(
    productId?: string,
  ): Promise<ProductAuditEntry[]> {
    const rows = await this.prisma.productAuditLog.findMany({
      where: productId ? { productId } : undefined,
      orderBy: { seq: 'asc' },
    });
    return rows.map(toAuditEntry);
  }

  /**
   * حجز شرطي ذري: إنقاص فقط إن كان المنتج منشوراً غير محذوف والمتغير
   * نشطاً والمخزون كافياً، ودفتر حركة بنفس المعاملة. مرجع مكرر بنفس
   * الكمية بلا أثر ثانٍ، وبكمية مختلفة تعارض — فلا بيع زائد ولا حجز مكرر.
   */
  async reserveStock(
    productId: string,
    variantId: string,
    qty: number,
    reference?: StockReference,
  ): Promise<StockChangeResult> {
    const ref = reference ?? { type: 'stock-reservation', id: randomUUID() };
    return this.prisma.$transaction(async (tx) => {
      await lockReference(tx, ref, variantId);
      const existing = await tx.stockMovement.findUnique({
        where: {
          type_referenceType_referenceId_variantId: {
            type: 'reserve',
            referenceType: ref.type,
            referenceId: ref.id,
            variantId,
          },
        },
      });
      if (existing) {
        if (existing.quantityDelta !== -qty || existing.productId !== productId) {
          return { status: 'reference_conflict' } as StockChangeResult;
        }
        const current = await this.fetchProductVariant(tx, productId, variantId);
        if (!current) return { status: 'variant_not_found' } as StockChangeResult;
        return {
          status: 'ok',
          ...current,
          reservationReference: ref,
          alreadyApplied: true,
        } as StockChangeResult;
      }
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, productId },
        include: { product: { select: { status: true, deletedAt: true } } },
      });
      if (!variant || variant.deletedAt) {
        const product = await tx.product.findUnique({
          where: { id: productId },
          select: { id: true },
        });
        return {
          status: product ? 'variant_not_found' : 'product_not_found',
        } as StockChangeResult;
      }
      if (variant.product.deletedAt || variant.product.status !== 'published') {
        return { status: 'product_not_found' } as StockChangeResult;
      }
      if (!variant.isActive) {
        return { status: 'variant_not_found' } as StockChangeResult;
      }
      const decremented = await tx.productVariant.updateMany({
        where: { id: variantId, productId, deletedAt: null, stock: { gte: qty } },
        data: { stock: { decrement: qty } },
      });
      if (decremented.count === 0) {
        const fresh = await tx.productVariant.findUnique({
          where: { id: variantId },
          select: { stock: true },
        });
        return {
          status: 'insufficient_stock',
          availableStock: fresh?.stock ?? 0,
        } as StockChangeResult;
      }
      const after = await tx.productVariant.findUniqueOrThrow({
        where: { id: variantId },
        select: { stock: true, sellerId: true },
      });
      const movement = await tx.stockMovement.create({
        data: {
          id: `smov-${randomUUID()}`,
          productId,
          variantId,
          sellerId: after.sellerId,
          type: 'reserve',
          quantityDelta: -qty,
          stockBefore: after.stock + qty,
          stockAfter: after.stock,
          referenceType: ref.type,
          referenceId: ref.id,
          reasonAr: ref.type === 'order' ? 'حجز مخزون لطلب' : 'حجز مخزون',
        },
      });
      await tx.product.update({
        where: { id: productId },
        data: { version: { increment: 1 } },
      });
      await applyStockAlertTransitions(tx, [variantId], movement.id);
      const current = await this.fetchProductVariant(tx, productId, variantId);
      return {
        status: 'ok',
        ...current!,
        reservationReference: ref,
      } as StockChangeResult;
    });
  }

  /**
   * تحرير مرة واحدة بمرجع الحجز: إعادة التحرير بنفس المرجع بلا أثر،
   * ومرجع بلا حجز مطابق أو بكمية مختلفة تعارض. بلا مرجع (مسار قديم)
   * يُولَّد مرجع تحرير جديد فيُسجَّل في الدفتر.
   */
  async releaseStock(
    productId: string,
    variantId: string,
    qty: number,
    reference?: StockReference,
  ): Promise<StockChangeResult> {
    const ref = reference ?? { type: 'legacy-release', id: randomUUID() };
    return this.prisma.$transaction(async (tx) => {
      await lockReference(tx, ref, variantId);
      const variant = await tx.productVariant.findFirst({
        where: { id: variantId, productId },
        select: { id: true, sellerId: true },
      });
      if (!variant) {
        const product = await tx.product.findUnique({
          where: { id: productId },
          select: { id: true },
        });
        return {
          status: product ? 'variant_not_found' : 'product_not_found',
        } as StockChangeResult;
      }
      if (reference) {
        const existingRelease = await tx.stockMovement.findUnique({
          where: {
            type_referenceType_referenceId_variantId: {
              type: 'release',
              referenceType: ref.type,
              referenceId: ref.id,
              variantId,
            },
          },
        });
        if (existingRelease) {
          if (
            existingRelease.quantityDelta !== qty ||
            existingRelease.productId !== productId
          ) {
            return { status: 'reference_conflict' } as StockChangeResult;
          }
          const current = await this.fetchProductVariant(tx, productId, variantId);
          return {
            status: 'ok',
            ...current!,
            reservationReference: ref,
            alreadyApplied: true,
          } as StockChangeResult;
        }
        const reserve = await tx.stockMovement.findUnique({
          where: {
            type_referenceType_referenceId_variantId: {
              type: 'reserve',
              referenceType: ref.type,
              referenceId: ref.id,
              variantId,
            },
          },
        });
        if (!reserve || reserve.quantityDelta !== -qty || reserve.productId !== productId) {
          return { status: 'reference_conflict' } as StockChangeResult;
        }
      }
      // دفعة 53: لقطة انتقال موحدة بقفل منتج قبل الزيادة.
      const favoriteBefore = await captureFavoriteStockBefore(tx, [productId]);
      await tx.productVariant.update({
        where: { id: variantId },
        data: { stock: { increment: qty } },
      });
      const after = await tx.productVariant.findUniqueOrThrow({
        where: { id: variantId },
        select: { stock: true },
      });
      const movement = await tx.stockMovement.create({
        data: {
          id: `smov-${randomUUID()}`,
          productId,
          variantId,
          sellerId: variant.sellerId,
          type: 'release',
          quantityDelta: qty,
          stockBefore: after.stock - qty,
          stockAfter: after.stock,
          referenceType: ref.type,
          referenceId: ref.id,
          reasonAr: ref.type === 'order' ? 'تحرير حجز طلب ملغي/منتهٍ' : 'تحرير حجز مخزون',
        },
      });
      await applyStockAlertTransitions(tx, [variantId], movement.id);
      await tx.product.update({
        where: { id: productId },
        data: { version: { increment: 1 } },
      });
      // عودة مخزون بتحرير حجز: تنبيه مفضلة عند انتقال 0 إلى >0 فقط.
      await enqueueFavoriteBackInStockTransitions(
        tx, favoriteBefore, `release:${ref.type}:${ref.id}`);
      const current = await this.fetchProductVariant(tx, productId, variantId);
      return {
        status: 'ok',
        ...current!,
        reservationReference: ref,
      } as StockChangeResult;
    });
  }

  private async fetchProductVariant(
    tx: Prisma.TransactionClient,
    productId: string,
    variantId: string,
  ): Promise<{ product: Product; variant: ProductVariant } | null> {
    const row = await tx.product.findUnique({
      where: { id: productId },
      include: productInclude,
    });
    if (!row) return null;
    const product = toProduct(row, this.signing);
    const variant = product.variants.find((v) => v.id === variantId);
    if (!variant) {
      // متغير محذوف منطقياً بعد الحجز: أعد صفّه الخام حتى يكتمل العقد.
      const raw = await tx.productVariant.findUnique({ where: { id: variantId } });
      if (!raw) return null;
      return { product, variant: toVariant(raw) };
    }
    return { product, variant };
  }

  /**
   * كتابة منتج كاملة بمعاملة واحدة: صف المنتج ومتغيراته وصوره ووسومه
   * وحركات تعديل مخزونه وتدقيقه — الكل أو لا شيء. قفل استشاري على
   * بائع المنتج يجعل فحص SKU وإدراجه بلا سباق، وفهارس فريدة جزئية
   * بلا حساسية حالة أحرف هي الحارس الأخير. الحفظ بإصدار قديم 409.
   */
  private async writeProduct(
    product: Product,
    auditEntries: ProductAuditEntry[],
    isCreate: boolean,
  ): Promise<Product> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'seller-sku:' + product.sellerId}))`;
        // دفعة 53: لقطة مخزون قابل للبيع قبل كتابة المتغيرات.
        const favoriteBefore = await captureFavoriteStockBefore(tx, [product.id]);
        await assertSkuFreeTx(tx, product);

        const existing = isCreate
          ? null
          : await tx.product.findUnique({
              where: { id: product.id },
              include: { variants: { where: { deletedAt: null } } },
            });
        if (!isCreate && !existing) {
          // حفظ منتج غير موجود يعيده كما هو دون إدراج (عقد ثابت).
          return product;
        }
        if (existing && existing.version !== (product.version ?? 0)) {
          throw productChangedError();
        }

        if (product.variants.length > 0) {
          const foreign = await tx.productVariant.findFirst({
            where: {
              id: { in: product.variants.map((v) => v.id) },
              productId: { not: product.id },
            },
            select: { id: true },
          });
          if (foreign) {
            throw bilingualError(
              HttpStatus.BAD_REQUEST,
              'INVALID_VARIANT_ID',
              'معرّف متغير غير صالح أو مكرر',
              'Invalid or duplicate variant id',
            );
          }
        }
        const operationId = randomUUID();
        const deleting = !!product.deletedAt && !existing?.deletedAt;
        // رابط نظيف ثابت: يُولّد عند الإنشاء (أو تعبئة غائب) ولا يتغير بعدها.
        let slug = existing?.slug ?? product.slug ?? null;
        if (!slug) {
          const base = slugifyProduct(product.nameEn || product.sku);
          slug = base;
          const taken = await tx.product.findUnique({
            where: { slug }, select: { id: true },
          });
          if (taken && taken.id !== product.id) {
            slug = `${base}-${product.id.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`;
          }
        }
        const data = {
          slug,
          sku: product.sku,
          categoryId: product.categoryId,
          sellerId: product.sellerId,
          nameAr: product.nameAr,
          nameEn: product.nameEn,
          descriptionAr: product.descriptionAr,
          descriptionEn: product.descriptionEn,
          priceYer: product.priceYer,
          currency: 'YER',
          status: product.status,
          suspendedBy: product.suspendedBy ?? null,
          suspensionReasonAr: product.suspensionReasonAr ?? null,
          suspensionReasonEn: product.suspensionReasonEn ?? null,
          lowStockThreshold: product.lowStockThreshold,
          isDemo: product.isDemo,
          deletedAt: product.deletedAt ? new Date(product.deletedAt) : null,
          createdAt: new Date(product.createdAt),
          updatedAt: new Date(product.updatedAt),
        };
        if (isCreate) {
          const max = await tx.product.aggregate({ _max: { sortOrder: true } });
          await tx.product.create({
            data: {
              id: product.id,
              ...data,
              version: 0,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
          });
        } else {
          const updated = await tx.product.updateMany({
            where: { id: product.id, version: existing!.version },
            data: { ...data, version: { increment: 1 } },
          });
          if (updated.count === 0) throw productChangedError();
        }

        const oldVariants = new Map(
          (existing?.variants ?? []).map((v) => [v.id, v]),
        );
        const seen = new Set<string>();
        for (const [index, v] of product.variants.entries()) {
          seen.add(v.id);
          const vData = {
            productId: product.id,
            sellerId: product.sellerId,
            sku: v.sku,
            nameAr: v.nameAr,
            nameEn: v.nameEn,
            priceDeltaYer: v.priceDeltaYer,
            stock: v.stock,
            lowStockThreshold: v.lowStockThreshold ?? null,
            attributes: v.attributes as Prisma.InputJsonValue,
            isActive: v.isActive ?? true,
            sortOrder: index,
            deletedAt: deleting ? new Date(product.deletedAt!) : null,
          };
          await tx.productVariant.upsert({
            where: { id: v.id },
            create: { id: v.id, ...vData },
            update: vData,
          });
          const delta = deleting
            ? -v.stock
            : v.stock - (oldVariants.get(v.id)?.stock ?? 0);
          if (delta !== 0) {
            await tx.stockMovement.create({
              data: {
                id: `smov-${randomUUID()}`,
                productId: product.id,
                variantId: v.id,
                sellerId: product.sellerId,
                type: 'adjust',
                quantityDelta: delta,
                stockBefore: v.stock - delta,
                stockAfter: v.stock,
                referenceType: isCreate ? 'product-create' : 'product-write',
                referenceId: isCreate ? product.id : operationId,
                reasonAr: isCreate ? 'مخزون ابتدائي عند إنشاء المنتج' : 'تعديل مخزون عبر حفظ المنتج',
                actorUserId: auditEntries[0]?.actorUserId ?? null,
                actorRole: auditEntries[0]?.actorRole ?? null,
              },
            });
          }
        }
        for (const old of existing?.variants ?? []) {
          if (seen.has(old.id)) continue;
          await tx.productVariant.update({
            where: { id: old.id },
            data: { deletedAt: new Date() },
          });
          if (old.stock > 0) {
            await tx.stockMovement.create({
              data: {
                id: `smov-${randomUUID()}`,
                productId: product.id,
                variantId: old.id,
                sellerId: product.sellerId,
                type: 'adjust',
                quantityDelta: -old.stock,
                stockBefore: old.stock,
                stockAfter: old.stock,
                referenceType: 'product-write',
                referenceId: operationId,
                reasonAr: 'إزالة متغير من المنتج',
                actorUserId: auditEntries[0]?.actorUserId ?? null,
                actorRole: auditEntries[0]?.actorRole ?? null,
              },
            });
          }
        }

        // الدفعة 10: حقل images في جسم المنتج للروابط/المفاتيح القديمة
        // الموسومة فقط؛ الصور المرفوعة الحقيقية (mime) تُدار بنقاط
        // الصور ولا يمسحها حفظ المنتج ولا يكتب فوقها.
        const uploadedImages = await tx.productImage.findMany({
          where: { productId: product.id, status: 'ready', mimeType: { not: null } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: { id: true },
        });
        await tx.productImage.deleteMany({
          where: { productId: product.id, mimeType: null },
        });
        const legacyImages = product.images.filter((image) => !image.mimeType);
        if (legacyImages.length + uploadedImages.length > 10) {
          throw bilingualError(
            HttpStatus.CONFLICT,
            'IMAGE_LIMIT_REACHED',
            'الحد الأقصى 10 صور لكل منتج',
            'Maximum 10 images per product',
          );
        }
        for (const [index, img] of uploadedImages.entries()) {
          await tx.productImage.update({
            where: { id: img.id },
            data: { sortOrder: 10000 + index },
          });
        }
        if (legacyImages.length > 0) {
          await tx.productImage.createMany({
            data: legacyImages.map((image, index) => ({
              id: `${product.id}-img-${index}`,
              productId: product.id,
              sellerId: product.sellerId,
              status: 'ready',
              url: image.url ?? null,
              storageKey: image.storageKey ?? null,
              altAr: image.altAr ?? null,
              altEn: image.altEn ?? null,
              isDemo: image.isDemo,
              sortOrder: index,
            })),
          });
        }
        for (const [index, img] of uploadedImages.entries()) {
          await tx.productImage.update({
            where: { id: img.id },
            data: { sortOrder: legacyImages.length + index },
          });
        }
        await tx.productTag.deleteMany({ where: { productId: product.id } });
        const uniqueTags = [...new Set(product.tags)];
        if (uniqueTags.length > 0) {
          await tx.productTag.createMany({
            data: uniqueTags.map((tag, index) => ({
              productId: product.id,
              tag,
              sortOrder: index,
            })),
          });
        }
        if (auditEntries.length > 0) {
          await tx.productAuditLog.createMany({
            data: auditEntries.map(toAuditRow),
          });
        }
        // تنبيهات مفضلة (الدفعة 17): منتج كان منشوراً وبقي منشوراً فقط؛
        // تغيّر أقل سعر نشط أو عودة مخزون من صفر. داخل المعاملة نفسها.
        if (existing && existing.status === 'published'
          && product.status === 'published' && !product.deletedAt) {
          const oldActive = existing.variants.filter((v) => v.isActive);
          const newActive = product.variants.filter((v) => v.isActive !== false);
          const oldMin = oldActive.length
            ? Math.min(...oldActive.map((v) => existing.priceYer + v.priceDeltaYer)) : null;
          const newMin = newActive.length
            ? Math.min(...newActive.map((v) => product.priceYer + v.priceDeltaYer)) : null;
          if (oldMin !== null && newMin !== null && oldMin !== newMin) {
            await enqueueFavoriteAlerts(tx, {
              productId: product.id, productNameAr: product.nameAr,
              type: 'favorite_price_changed',
              titleAr: `تغيّر سعر «${product.nameAr}» في مفضلتك إلى ${newMin} ر.ي`,
              titleEn: `Price changed for a favorite product to ${newMin} YER`,
              operationId,
            });
          }
        }
        // عودة مخزون عبر حفظ منتج/متغير: آلية الانتقال الموحدة (53).
        await enqueueFavoriteBackInStockTransitions(
          tx, favoriteBefore, `product-write:${operationId}`);
        // انخفاض سعر أسطر قوائم محفوظة عبر حفظ منتج/متغير (62):
        // حالة مطالبة لكل سطر داخل معاملة تغيير السعر نفسها.
        await evaluateSavedListPriceDrops(
          tx, [product.id], `product-write:${operationId}`);
        // تنبيهات مخزون بائع/إدارة (الدفعة 21) داخل معاملة الكتابة.
        await applyStockAlertTransitions(
          tx, product.variants.map((v) => v.id), operationId);
        // الدفعة 60: إشعار منتج جديد لمتابعي المتجر عند انتقال
        // فعلي إلى published وحده (إنشاء منشور أو نشر مسودة)؛
        // تعديل منشور أو إعادة نشر بعد إخفاء لا يرسل «جديد» ثانياً
        // بالمطالبة الذرية داخل المساعد، وكل ذلك بمعاملة النشر.
        const firstPublishTransition = product.status === 'published'
          && !product.deletedAt
          && (isCreate || (existing !== null && existing.status !== 'published'));
        if (firstPublishTransition) {
          await claimFirstPublishAndNotifyFollowers(tx, {
            productId: product.id, sellerId: product.sellerId,
          });
        }
        const row = await tx.product.findUniqueOrThrow({
          where: { id: product.id },
          include: productInclude,
        });
        return toProduct(row, this.signing);
      });
    } catch (error) {
      throw mapSkuUniqueViolation(error, product);
    }
  }
}

function toAuditRow(entry: ProductAuditEntry) {
  return {
    id: entry.id,
    productId: entry.productId,
    sellerId: entry.sellerId,
    action: entry.action,
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    reasonAr: entry.reasonAr ?? null,
    reasonEn: entry.reasonEn ?? null,
    at: new Date(entry.at),
  };
}

function toAuditEntry(row: {
  id: string;
  productId: string;
  sellerId: string;
  action: string;
  actorUserId: string;
  actorRole: string;
  reasonAr: string | null;
  reasonEn: string | null;
  at: Date;
}): ProductAuditEntry {
  return {
    id: row.id,
    productId: row.productId,
    sellerId: row.sellerId,
    action: row.action as ProductAuditEntry['action'],
    actorUserId: row.actorUserId,
    actorRole: row.actorRole,
    ...(row.reasonAr !== null ? { reasonAr: row.reasonAr } : {}),
    ...(row.reasonEn !== null ? { reasonEn: row.reasonEn } : {}),
    at: row.at.toISOString(),
  };
}

/** قفل مرجع عملية مخزون داخل المعاملة: نفس المرجع يُعالج تسلسلياً. */
async function lockReference(
  tx: Prisma.TransactionClient,
  reference: StockReference,
  variantId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'stock-ref:' + reference.type + ':' + reference.id + ':' + variantId}))`;
}

async function assertSkuFreeTx(
  tx: Prisma.TransactionClient,
  product: Product,
): Promise<void> {
  const others = await tx.product.findMany({
    where: {
      sellerId: product.sellerId,
      deletedAt: null,
      id: { not: product.id },
    },
    select: { sku: true },
  });
  if (others.some((p) => p.sku.toLowerCase() === product.sku.toLowerCase())) {
    throw duplicateProductSkuError();
  }
  if (product.variants.length === 0) return;
  const otherVariants = await tx.productVariant.findMany({
    where: {
      sellerId: product.sellerId,
      deletedAt: null,
      productId: { not: product.id },
    },
    select: { sku: true },
  });
  const taken = new Set(otherVariants.map((v) => v.sku.toLowerCase()));
  for (const v of product.variants) {
    if (taken.has(v.sku.toLowerCase())) throw duplicateVariantSkuError(v.sku);
  }
}

/** حارس أخير: انتهاك فهرس SKU الفريد يُترجم لنفس 409 العقد. */
function mapSkuUniqueViolation(error: unknown, product: Product): unknown {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  ) {
    const text = `${JSON.stringify(error.meta ?? {})} ${error.message}`;
    if (text.includes('product_variants_seller_sku')) {
      return duplicateVariantSkuError(product.variants[0]?.sku ?? product.sku);
    }
    if (text.includes('products_seller_sku')) {
      return duplicateProductSkuError();
    }
  }
  return error;
}
