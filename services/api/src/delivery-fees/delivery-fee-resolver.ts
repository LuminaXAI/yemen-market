import { Prisma } from '@prisma/client';
import {
  DeliveryFeeContext,
  ResolvedDeliveryFee,
  ResolvedDeliveryZone,
  ReturnFeePolicySnapshot,
} from './delivery-fees.types';

/**
 * حلّ قاعدة رسم التوصيل المطبقة من PostgreSQL (الدفعة 15).
 * يعمل على عميل Prisma أو معاملة الإتمام نفسها: داخل المعاملة
 * تُقفل صفوف القواعد المرشحة FOR SHARE فيتسلسل تعديل الإدارة
 * (FOR UPDATE) مع الإتمام — إما لقطة القاعدة قبل التعديل أو
 * فشل/قاعدة بعدها، لا لقطة مختلطة. لا fallback ولا رقم صامت:
 * غياب قاعدة مطابقة يرجع null والمستدعي يفشل صراحة.
 */

type Client = {
  $queryRaw: <T>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
};

interface ZoneRow {
  id: string; code: string; name_ar: string; name_en: string;
  governorate_code: string; min_distance_m: number | null;
  max_distance_m: number | null; is_demo: boolean;
}

interface RuleRow {
  id: string; seq: number;
  governorate_code: string | null; district_code: string | null;
  neighborhood_id: string | null;
  zone_id: string | null; seller_id: string | null;
  category_id: string | null;
  fee_yer: number; free_threshold_yer: number | null;
  is_demo: boolean;
  effective_from: Date; effective_until: Date | null;
}

/** درجة الأولوية 1..13 كما في delivery-fees.types. */
export function priorityTier(rule: {
  seller_id: string | null; category_id: string | null;
  district_code: string | null; zone_id: string | null;
  governorate_code: string | null;
  neighborhood_id?: string | null;
}): number {
  const seller = Boolean(rule.seller_id);
  const category = Boolean(rule.category_id);
  const district = Boolean(rule.district_code) || Boolean(rule.neighborhood_id);
  const zone = Boolean(rule.zone_id);
  if (seller && category && district) return 1;
  if (seller && category && zone) return 2;
  if (seller && district) return 3;
  if (seller && zone) return 4;
  if (seller && category) return 5;
  if (seller) return 6;
  if (category && district) return 7;
  if (category && zone) return 8;
  if (category) return 9;
  if (district) return 10;
  if (zone) return 11;
  if (rule.governorate_code) return 12;
  return 13;
}

export function scopeLabel(rule: RuleRow): string {
  const parts: string[] = [];
  if (rule.seller_id) parts.push('seller');
  if (rule.category_id) parts.push('category');
  if (rule.neighborhood_id) parts.push('neighborhood');
  else if (rule.district_code) parts.push('district');
  if (rule.zone_id) parts.push('zone');
  if (parts.length === 0) {
    return rule.governorate_code ? 'governorate' : 'global';
  }
  return parts.join('+');
}

const SCOPE_AR: Record<string, string> = {
  seller: 'رسم خاص بالبائع',
  category: 'رسم خاص بالفئة',
  district: 'رسم المديرية',
  neighborhood: 'رسم الحي',
  zone: 'رسم منطقة التوصيل',
  governorate: 'رسم المحافظة',
  global: 'الرسم العام',
};

function explanation(rule: RuleRow, zone: ResolvedDeliveryZone | null) {
  const scope = scopeLabel(rule);
  const baseAr = scope.split('+').map((p) => SCOPE_AR[p] ?? p).join(' + ');
  const zoneAr = zone
    ? `، المنطقة «${zone.nameAr}»${zone.minDistanceM !== null || zone.maxDistanceM !== null
      ? ` (نطاق مسافة تضبطه الإدارة: ${zone.minDistanceM !== null ? `${zone.minDistanceM / 1000}` : '0'}–${zone.maxDistanceM !== null ? `${zone.maxDistanceM / 1000}` : '∞'} كم، لا تُحسب مسافة فعلية من خرائط خارجية)`
      : ''}`
    : '';
  const demoAr = rule.is_demo ? ' — قاعدة تجريبية موسومة للاختبار لا رسم حقيقي مقرر' : '';
  const freeAr = rule.free_threshold_yer !== null
    ? `، والتوصيل مجاني عند مجموع بعد الخصم ${rule.free_threshold_yer} ريال فأكثر`
    : '، ولا حد توصيل مجاني في هذه القاعدة';
  return {
    ar: `${baseAr}: ${rule.fee_yer} ريال${zoneAr}${freeAr}${demoAr}`,
    en: `Delivery fee rule (${scope}): ${rule.fee_yer} YER${zone ? `, zone "${zone.nameEn}"` : ''}${rule.free_threshold_yer !== null ? `, free at subtotal after discount >= ${rule.free_threshold_yer} YER` : ', no free-delivery threshold'}${rule.is_demo ? ' — demo rule, not an approved real fee' : ''}`,
  };
}

/** حسم منطقة التوصيل: اختيار صريح نشط أولاً ثم ربط المديرية. */
export async function resolveDeliveryZone(
  client: Client,
  ctx: Pick<DeliveryFeeContext, 'governorateCode' | 'districtCode' | 'explicitZoneId'>,
): Promise<ResolvedDeliveryZone | null> {
  const map = (row: ZoneRow, source: 'explicit' | 'district'): ResolvedDeliveryZone => ({
    id: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en,
    governorateCode: row.governorate_code,
    minDistanceM: row.min_distance_m, maxDistanceM: row.max_distance_m,
    isDemo: row.is_demo, source,
  });
  if (ctx.explicitZoneId) {
    const rows = await client.$queryRaw<ZoneRow[]>`
      SELECT "id", "code", "name_ar", "name_en", "governorate_code",
             "min_distance_m", "max_distance_m", "is_demo"
      FROM "delivery_zones"
      WHERE "id" = ${ctx.explicitZoneId} AND "is_active"
        AND "governorate_code" = ${ctx.governorateCode}`;
    if (rows[0]) return map(rows[0], 'explicit');
    // منطقة صريحة معطلة/غير مطابقة لا تُستخدم صامتاً: نكمل لربط
    // المديرية، ولقطة الطلب تُظهر المنطقة المحسومة فعلاً.
  }
  const rows = await client.$queryRaw<ZoneRow[]>`
    SELECT z."id", z."code", z."name_ar", z."name_en", z."governorate_code",
           z."min_distance_m", z."max_distance_m", z."is_demo"
    FROM "delivery_zone_districts" zd
    JOIN "delivery_zones" z ON z."id" = zd."zone_id" AND z."is_active"
    WHERE zd."governorate_code" = ${ctx.governorateCode}
      AND zd."district_code" = ${ctx.districtCode}`;
  return rows[0] ? map(rows[0], 'district') : null;
}

/**
 * القاعدة المطبقة أو null عند الغياب. قاعدة بائع/فئة لا تنطبق
 * إلا إذا غطت كل عناصر الطلب (بائع واحد/فئة واحدة).
 */
export async function resolveDeliveryFee(
  client: Client,
  ctx: DeliveryFeeContext,
  options: { lockForShare?: boolean } = {},
): Promise<ResolvedDeliveryFee | null> {
  const zone = await resolveDeliveryZone(client, ctx);
  const singleSeller = ctx.sellerIds.length === 1 ? ctx.sellerIds[0] : null;
  const singleCategory = ctx.categoryIds.length === 1 ? ctx.categoryIds[0] : null;
  const lock = options.lockForShare ? Prisma.sql`FOR SHARE` : Prisma.empty;
  const rows = await client.$queryRaw<RuleRow[]>`
    SELECT "id", "seq", "governorate_code", "district_code",
           "neighborhood_id", "zone_id",
           "seller_id", "category_id", "fee_yer", "free_threshold_yer",
           "is_demo", "effective_from", "effective_until"
    FROM "delivery_fee_rules"
    WHERE "is_active"
      AND "effective_from" <= ${ctx.now}
      AND ("effective_until" IS NULL OR "effective_until" > ${ctx.now})
      AND ("governorate_code" IS NULL OR "governorate_code" = ${ctx.governorateCode})
      AND ("district_code" IS NULL OR "district_code" = ${ctx.districtCode})
      AND ("neighborhood_id" IS NULL
           OR "neighborhood_id" = ${ctx.neighborhoodId ?? null})
      AND ("zone_id" IS NULL OR "zone_id" = ${zone?.id ?? null})
      AND ("seller_id" IS NULL OR "seller_id" = ${singleSeller})
      AND ("category_id" IS NULL OR "category_id" = ${singleCategory})
    ORDER BY "seq" ASC
    ${lock}`;
  if (rows.length === 0) return null;
  const ranked = [...rows].sort((a, b) => {
    const tierDiff = priorityTier(a) - priorityTier(b);
    if (tierDiff !== 0) return tierDiff;
    // مديرية+منطقة معاً قبل مديرية وحدها داخل الدرجة.
    const geo = (r: RuleRow) =>
      (r.neighborhood_id ? 4 : 0) + (r.district_code ? 2 : 0)
      + (r.zone_id ? 1 : 0);
    if (geo(b) !== geo(a)) return geo(b) - geo(a);
    // محافظة محددة قبل العامة داخل الدرجة.
    const gov = (r: RuleRow) => (r.governorate_code ? 1 : 0);
    if (gov(b) !== gov(a)) return gov(b) - gov(a);
    return a.seq - b.seq;
  });
  const rule = ranked[0];
  const isFree = rule.free_threshold_yer !== null
    && ctx.subtotalAfterDiscountYer >= rule.free_threshold_yer;
  const text = explanation(rule, zone);
  return {
    ruleId: rule.id,
    scope: scopeLabel(rule),
    priorityTier: priorityTier(rule),
    governorateCode: rule.governorate_code,
    districtCode: rule.district_code,
    neighborhoodId: rule.neighborhood_id,
    zoneId: rule.zone_id,
    sellerId: rule.seller_id,
    categoryId: rule.category_id,
    baseFeeYer: rule.fee_yer,
    freeThresholdYer: rule.free_threshold_yer,
    chargedFeeYer: isFree ? 0 : rule.fee_yer,
    isFree,
    isDemo: rule.is_demo,
    effectiveFrom: new Date(rule.effective_from).toISOString(),
    effectiveUntil: rule.effective_until
      ? new Date(rule.effective_until).toISOString() : null,
    zone,
    explanationAr: text.ar,
    explanationEn: text.en,
  };
}

/** لقطة سياسة تحمّل الرسم الحالية (تُلتقط في الطلب وقت إنشائه). */
export async function loadReturnFeePolicy(
  client: Client,
): Promise<ReturnFeePolicySnapshot> {
  const rows = await client.$queryRaw<{
    version: number; customer_fault_bearer: string;
    seller_fault_bearer: string; platform_fault_bearer: string;
    default_bearer: string;
  }[]>`
    SELECT "version", "customer_fault_bearer", "seller_fault_bearer",
           "platform_fault_bearer", "default_bearer"
    FROM "delivery_fee_return_policy" WHERE "id" = 'default'`;
  const row = rows[0];
  if (!row) {
    // غياب الصف (قاعدة قبل Seed) = الافتراضي الموثق نفسه، لا صمت.
    return {
      version: 0, customerFaultBearer: 'customer',
      sellerFaultBearer: 'seller', platformFaultBearer: 'platform',
      defaultBearer: 'customer',
    };
  }
  return {
    version: row.version,
    customerFaultBearer: row.customer_fault_bearer as ReturnFeePolicySnapshot['customerFaultBearer'],
    sellerFaultBearer: row.seller_fault_bearer as ReturnFeePolicySnapshot['sellerFaultBearer'],
    platformFaultBearer: row.platform_fault_bearer as ReturnFeePolicySnapshot['platformFaultBearer'],
    defaultBearer: row.default_bearer as ReturnFeePolicySnapshot['defaultBearer'],
  };
}
