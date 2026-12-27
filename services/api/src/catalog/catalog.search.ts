import { ProductSort } from './catalog.types';

/**
 * بحث الكتالوج العام في PostgreSQL (DB-7): الخدمة تتحقق من المدخلات
 * وتطبّع نص البحث، والمستودع ينفّذ الفلاتر والترتيب والصفحات بـSQL.
 */
export interface CatalogSearchQuery {
  /** نص بحث مطبّع بـ normalizeText (فارغ = بلا بحث نصي). */
  normalizedQuery: string;
  categoryId?: string;
  sellerId?: string;
  governorateCode?: string;
  districtCode?: string;
  neighborhoodId?: string;
  minRating?: number;
  minPriceYer?: number;
  maxPriceYer?: number;
  inStockOnly?: boolean;
  dataScope?: 'all' | 'demo' | 'real';
  /** نص البحث الأصلي قبل التطبيع لإعلانه في الاستجابة. */
  rawQuery?: string;
  sort: ProductSort;
  page: number;
  pageSize: number;
}

/**
 * تطبيع نص البحث العربي/الإنجليزي: حروف صغيرة، إزالة التشكيل والتطويل،
 * وتوحيد صور الحروف (أإآ→ا، ة→ه، ى→ي، ؤ→و، ئ→ي) حتى يجد «قهوه» منتج «قهوة».
 * يقابله في PostgreSQL دالة normalize_search_text في ترحيلة DB-1.
 */
export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .trim();
}

/** مقارنة ترتيب نتائج البحث (عربية localeCompare) على معرفات SQL المطابقة. */
export interface CatalogMatch {
  id: string;
  nameAr: string;
  minPriceYer: number;
  ratingAverage?: number | null;
  ratingCount?: number;
  createdAtMs?: number;
  /** درجة صلة البحث النصي من SQL (أعلى = أقرب). */
  relevance?: number;
}

export function compareCatalogProducts(
  sort: ProductSort,
  a: CatalogMatch,
  b: CatalogMatch,
): number {
  if (sort === 'price_asc') {
    return a.minPriceYer - b.minPriceYer || a.id.localeCompare(b.id);
  }
  if (sort === 'price_desc') {
    return b.minPriceYer - a.minPriceYer || a.id.localeCompare(b.id);
  }
  if (sort === 'rating_desc') {
    return (b.ratingAverage ?? -1) - (a.ratingAverage ?? -1)
      || (b.ratingCount ?? 0) - (a.ratingCount ?? 0)
      || a.id.localeCompare(b.id);
  }
  if (sort === 'newest') {
    return (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)
      || a.id.localeCompare(b.id);
  }
  if (sort === 'relevance') {
    return (b.relevance ?? 0) - (a.relevance ?? 0)
      || (b.ratingAverage ?? -1) - (a.ratingAverage ?? -1)
      || a.nameAr.localeCompare(b.nameAr, 'ar')
      || a.id.localeCompare(b.id);
  }
  return a.nameAr.localeCompare(b.nameAr, 'ar') || a.id.localeCompare(b.id);
}

/** توليد slug منتج من الاسم الإنجليزي أو SKU؛ لاحقة فريدة عند الحاجة خادمياً. */
export function slugifyProduct(value: string): string {
  const slug = value.toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'product';
}

/**
 * الدفعة 38: تصحيح إملائي عربي شفاف — أخطاء شائعة معلنة في الكود
 * (لا نموذج غامض): تكرار حرف، قلب حرفين متجاورين، وحذف/زيادة حرف
 * واحد، بمقارنة مفردات الكتالوج الفعلية (أسماء/وسوم/تصنيفات/مرادفات).
 * التطبيع القائم يغطي ة/ه وى/ي والهمزات والتشكيل أصلاً.
 */
export function collapseRepeatedLetters(token: string): string {
  return token.replace(/(.)\1+/g, '$1');
}

/** مسافة تحرير محدودة (إدراج/حذف/استبدال/قلب متجاور) حتى حد معلن. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Number.POSITIVE_INFINITY;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
      rowMin = Math.min(rowMin, dp[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return dp[a.length][b.length];
}

/**
 * أفضل تصحيح لكلمة من مفردات فعلية: مسافة 1 لكلمة 4+، و2 لكلمة 7+،
 * أو تطابق بعد ضغط الحروف المكررة. null إن لا مرشح قريب بما يكفي.
 */
export function correctToken(
  token: string,
  vocabulary: Iterable<string>,
): string | null {
  if (token.length < 4) return null;
  const max = token.length >= 7 ? 2 : 1;
  const collapsed = collapseRepeatedLetters(token);
  let best: string | null = null;
  let bestDistance = max + 1;
  for (const word of vocabulary) {
    if (word === token || word.length < 3) continue;
    if (collapseRepeatedLetters(word) === collapsed && word !== token) {
      return word;
    }
    const d = editDistance(token, word, max);
    if (d <= max && (d < bestDistance
      || (d === bestDistance && best !== null && word.localeCompare(best, 'ar') < 0))) {
      best = word;
      bestDistance = d;
      if (d === 1 && token.length < 7) {
        // لا نوقف: مرشح أبجدي أقرب قد يأتي، والمفردات صغيرة.
      }
    }
  }
  return best;
}

/** معايير الترتيب المعلنة للعميل (شفافية الدفعة 38) لكل فرز. */
export function rankingCriteriaAr(sort: ProductSort, hasQuery: boolean): string[] {
  if (sort === 'price_asc') return ['أقل سعر وحدة أولاً', 'ثم المعرّف لحسم التعادل'];
  if (sort === 'price_desc') return ['أعلى سعر وحدة أولاً', 'ثم المعرّف لحسم التعادل'];
  if (sort === 'rating_desc') {
    return ['أعلى متوسط تقييم منشور أولاً', 'ثم أكثر عدد مراجعات', 'ثم المعرّف لحسم التعادل'];
  }
  if (sort === 'newest') return ['الأحدث إنشاءً أولاً', 'ثم المعرّف لحسم التعادل'];
  if (sort === 'name') return ['الاسم العربي أبجدياً', 'ثم المعرّف لحسم التعادل'];
  return hasQuery
    ? [
        'بداية اسم المنتج تطابق بحثك (100)',
        'اسم المنتج يحتوي بحثك (60) أو مرادفه المعلن (50)',
        'اسم إنجليزي مطابق (40) ثم وسم مطابق (30) ثم وصف (10)',
        'ثم أعلى تقييم منشور، ثم الاسم، ثم المعرّف لحسم التعادل',
        'لا دفع مقابل ترتيب ولا ترتيب مدفوع',
      ]
    : ['أعلى تقييم منشور أولاً', 'ثم الاسم العربي', 'ثم المعرّف لحسم التعادل'];
}
