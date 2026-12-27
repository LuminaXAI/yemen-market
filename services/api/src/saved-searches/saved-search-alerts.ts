import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { normalizeText } from '../catalog/catalog.search';

/**
 * الدفعة 67: تنبيه بحث محفوظ عند أول نشر فعلي لمنتج مطابق.
 *
 * يُستدعى من مطالبة أول النشر المشتركة (الدفعة 60) داخل معاملة
 * النشر نفسها بعد نجاح المطالبة الذرية على المنتج، فكل مسارات
 * أول النشر القائمة مغطاة بلا مسار موازٍ: إنشاء منشور ونشر
 * مسودة وتعديل حالة عبر writeProduct (بائع؛ رفع إيقاف الإدارة
 * يعيد مسودة فينشرها البائع من المسار نفسه) واستيراد CSV
 * منشوراً/ناشراً لمسودة. نسخ منتج ينشئ مسودة دائماً واستعادة
 * أرشيف/رفع إيقاف تعيد مسودة والإخفاء الجماعي إخفاء فقط، فلا
 * نشر فيها؛ نشر النسخة/المستعادة لاحقاً أول نشر لها فيمر هنا.
 *
 * المطابقة مرآة بحث الكتالوج العام: منتج منشور غير محذوف/
 * مؤرشف وبائع نشط وتصنيف منشور، نص مطبّع (عبارة كاملة أو
 * مرادف معلن نشط) في الاسم/الوصف/الوسوم/أسماء متغيرات نشطة،
 * تصنيف يشمل الأحفاد عبر سلسلة منشورة، محافظة/مديرية بائع،
 * أقل سعر وحدة نشطة ضمن النطاق، متوسط تقييم منشور لا يقل عن
 * الحد (منتج جديد بلا مراجعات لا يطابق حد تقييم)، وتوفر
 * مخزون متغير نشط عند اشتراطه. بحث موقوف لا ينبّه، وإنشاء
 * بحث لا يفحص القائم فلا أثر رجعي، وإعادة نشر بعد إخفاء لا
 * تصل هنا أصلاً بمطالبة المنتج، ومطالبة مطابقة فريدة لكل
 * بحث/منتج + dedupe Outbox يمنعان التكرار عند إعادة معالجة.
 *
 * قفل استشاري واحد (saved-search-match) تشاركه كتابات البحث
 * المحفوظ والمطابقة فيتسلسل إنشاء/تفعيل/إيقاف/حذف بحث مع
 * النشر: بحث ملتزم قبل النشر يُطابَق، وبحث يلتزم بعده لا
 * يصله المنتج بأثر رجعي. النوع saved_search_match فئته
 * القائمة inventory (كتنبيهات المفضلة والقوائم) فيحترم
 * المعالج كتم/هدوء/ملخص العميل، بلا SMS/FCM وبلا ترتيب
 * مدفوع وبلا بيانات حساسة (اسم البحث والمنتج ورابط داخلي).
 */
export const SAVED_SEARCH_MATCH_TYPE = 'saved_search_match';

export async function lockSavedSearchMatch(
  tx: Prisma.TransactionClient,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'saved-search-match'}))`;
}

interface CandidateSearch {
  id: string;
  customerId: string;
  name: string;
  normalizedQuery: string;
  categoryId: string | null;
  governorateCode: string | null;
  districtCode: string | null;
  minPriceYer: number | null;
  maxPriceYer: number | null;
  minRating: number | null;
  inStockOnly: boolean;
}

/**
 * يطابق البحوث النشطة مع منتج طُولب أول نشره للتو داخل معاملة
 * النشر، ويكتب مطالبة + Outbox واحداً لكل بحث مطابق. يعيد عدد
 * التنبيهات المكتوبة. فشل أي كتابة يرجع بمعاملة النشر كلها.
 */
export async function notifySavedSearchMatches(
  tx: Prisma.TransactionClient,
  productId: string,
  now: Date,
): Promise<number> {
  await lockSavedSearchMatch(tx);
  const product = await tx.product.findUnique({
    where: { id: productId },
    select: {
      id: true, slug: true, nameAr: true, nameEn: true,
      descriptionAr: true, descriptionEn: true, priceYer: true,
      categoryId: true, status: true, deletedAt: true,
      archivedAt: true,
      seller: {
        select: {
          status: true, governorateCode: true, districtCode: true,
        },
      },
      variants: {
        where: { deletedAt: null, isActive: true },
        select: {
          nameAr: true, nameEn: true, priceDeltaYer: true, stock: true,
        },
      },
      tags: { select: { tag: true } },
    },
  });
  if (
    !product || product.status !== 'published' || product.deletedAt
    || product.archivedAt || product.seller.status !== 'active'
  ) {
    return 0;
  }
  // سلسلة تصنيف منشورة من المنتج صعوداً (مرآة شجرة الكتالوج):
  // تصنيف منتج غير منشور يعني منتجاً غير ظاهر عاماً فلا تنبيه.
  const categories = await tx.category.findMany({
    select: { id: true, parentId: true, status: true },
  });
  const byId = new Map(categories.map((c) => [c.id, c]));
  const publishedAncestors = new Set<string>();
  let cursor = byId.get(product.categoryId);
  while (cursor && cursor.status === 'published'
    && !publishedAncestors.has(cursor.id)) {
    publishedAncestors.add(cursor.id);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  if (!publishedAncestors.has(product.categoryId)) return 0;

  const prices = product.variants.map(
    (v) => product.priceYer + v.priceDeltaYer);
  const minPriceYer = prices.length ? Math.min(...prices) : null;
  const inStock = product.variants.some((v) => v.stock > 0);
  const rating = await tx.productReview.aggregate({
    where: { productId: product.id, status: 'published' },
    _avg: { rating: true },
  });
  const ratingAverage = rating._avg.rating;

  const searches = await tx.customerSavedSearch.findMany({
    where: { isActive: true },
    orderBy: { seq: 'asc' },
    select: {
      id: true, customerId: true, name: true, normalizedQuery: true,
      categoryId: true, governorateCode: true, districtCode: true,
      minPriceYer: true, maxPriceYer: true, minRating: true,
      inStockOnly: true,
    },
  }) as CandidateSearch[];
  if (searches.length === 0) return 0;

  const synonyms = searches.some((s) => s.normalizedQuery)
    ? await tx.searchSynonym.findMany({
        where: { isActive: true },
        orderBy: [{ normalizedTerm: 'asc' }],
        select: { normalizedTerm: true, normalizedExpansion: true },
      })
    : [];
  const haystacks = [
    product.nameAr, product.nameEn,
    product.descriptionAr, product.descriptionEn,
    ...product.tags.map((t) => t.tag),
    ...product.variants.flatMap((v) => [v.nameAr, v.nameEn]),
  ].map((text) => normalizeText(text ?? ''));
  const textMatches = (normalizedQuery: string): boolean => {
    if (!normalizedQuery) return true;
    const tokens = new Set(normalizedQuery.split(/\s+/).filter(Boolean));
    const phrases = [normalizedQuery];
    for (const synonym of synonyms) {
      if (normalizedQuery === synonym.normalizedTerm
        || normalizedQuery.includes(synonym.normalizedTerm)
        || tokens.has(synonym.normalizedTerm)) {
        if (!phrases.includes(synonym.normalizedExpansion)) {
          phrases.push(synonym.normalizedExpansion);
        }
      }
    }
    return phrases.some(
      (phrase) => haystacks.some((text) => text.includes(phrase)));
  };

  const matched = searches.filter((search) => {
    if (search.categoryId
      && !publishedAncestors.has(search.categoryId)) return false;
    if (search.governorateCode
      && search.governorateCode !== product.seller.governorateCode) {
      return false;
    }
    if (search.districtCode
      && search.districtCode !== product.seller.districtCode) return false;
    if (search.minPriceYer !== null
      && (minPriceYer === null || minPriceYer < search.minPriceYer)) {
      return false;
    }
    if (search.maxPriceYer !== null
      && (minPriceYer === null || minPriceYer > search.maxPriceYer)) {
      return false;
    }
    if (search.minRating !== null
      && (ratingAverage === null || ratingAverage < search.minRating)) {
      return false;
    }
    if (search.inStockOnly && !inStock) return false;
    return textMatches(search.normalizedQuery);
  });
  if (matched.length === 0) return 0;

  // مطالبة ذرية لكل بحث/منتج: المُدخل فعلاً وحده يُنبَّه.
  const claimedRows = await tx.$queryRaw<Array<{ search_id: string }>>`
    INSERT INTO "customer_saved_search_matches"
      ("search_id", "customer_id", "product_id", "matched_at")
    SELECT s."id", s."customer_id", ${product.id}, ${now}
    FROM "customer_saved_searches" s
    WHERE s."id" IN (${Prisma.join(matched.map((m) => m.id))})
    ON CONFLICT ("search_id", "product_id") DO NOTHING
    RETURNING "search_id"`;
  const claimedIds = new Set(claimedRows.map((r) => r.search_id));
  const freshRows = matched.filter((s) => claimedIds.has(s.id));
  if (freshRows.length === 0) return 0;

  const linkPath = product.slug
    && /^[a-z0-9][a-z0-9-]*$/.test(product.slug)
    ? `/products/${product.slug}`
    : '/saved-searches';
  const result = await tx.outboxEvent.createMany({
    data: freshRows.map((search) => {
      const dedupeKey =
        `outbox:${SAVED_SEARCH_MATCH_TYPE}:${search.id}:`
        + `${product.id}:${search.customerId}`;
      return {
        id: randomUUID(),
        aggregateType: 'product',
        aggregateId: product.id,
        eventType: SAVED_SEARCH_MATCH_TYPE,
        recipientUserId: search.customerId,
        recipientRole: 'customer',
        dedupeKey,
        payload: {
          id: randomUUID(),
          userId: search.customerId,
          role: 'customer',
          type: SAVED_SEARCH_MATCH_TYPE,
          titleAr:
            `منتج جديد يطابق بحثك المحفوظ «${search.name}»: `
            + `«${product.nameAr}»`,
          titleEn:
            `New product matching your saved search `
            + `“${search.name}”: ${product.nameEn || product.nameAr}`,
          bodyAr:
            'نُشر منتج جديد يطابق فلاتر بحثك المحفوظ؛ افتحه '
            + 'لعرض التفاصيل بالسعر الحالي. لا يُحجز مخزون.',
          bodyEn:
            'A new product matching your saved search filters '
            + 'was published; open it for details at the current '
            + 'price. No stock is reserved.',
          linkPath,
          entityType: 'product',
          entityId: product.id,
          channel: 'in_app',
          fcmStatus: 'not_configured',
          dedupeKey,
          createdAt: now.toISOString(),
        },
        status: 'pending',
        attempts: 0,
        availableAt: now,
        createdAt: now,
        updatedAt: now,
      };
    }),
    skipDuplicates: true,
  });
  await tx.customerSavedSearch.updateMany({
    where: { id: { in: freshRows.map((s) => s.id) } },
    data: {
      alertCount: { increment: 1 },
      lastAlertedAt: now,
      updatedAt: now,
    },
  });
  return result.count;
}
