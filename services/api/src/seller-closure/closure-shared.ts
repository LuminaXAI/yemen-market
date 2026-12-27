import { Prisma } from '@prisma/client';

/**
 * الدفعة 55 — إغلاق متجر البائع المؤقت/وضع الإجازة: منطق مشترك
 * بين خدمة البائع والكتالوج العام والسلة وفرض الإتمام.
 *
 * الحالة مشتقة دائماً من التواريخ بتوقيت الخادم (العرض بتوقيت
 * عدن Asia/Aden في الواجهات): scheduled قبل البداية، active بين
 * البداية والنهاية الفعلية، ended بعدها طبيعياً أو بإنهاء مبكر،
 * cancelled بإلغاء إغلاق مجدول. الانتهاء مشتق فلا عمل مجدول
 * ولا أثر مالي عند العودة، والإغلاق يمنع إنشاء طلبات جديدة فقط
 * (طلبات قائمة/توصيل/إرجاع/دعم/تسويات لا تتأثر).
 *
 * ترتيب الأقفال الموثق لمنع سباق إغلاق/إتمام والجمود:
 * قفل عميل استشاري (إتمام) ← صفوف البائعين مرتبة بالمعرّف
 * FOR UPDATE ← صف كوبون ← حساب ولاء/محفظة ← صفوف متغيرات.
 * ضبط/إلغاء/إنهاء الإغلاق يقفل صف البائع نفسه أولاً ولا يقفل
 * عميلاً أبداً، فلا دورة أقفال: إما يلتزم الإغلاق أولاً فيراه
 * الإتمام المنتظر ويرفض، أو يلتزم الطلب أولاً فينتظر الإغلاق
 * حتى يكتمل الطلب الذي بدأ قبله — لا طلب بعد إغلاق ملتزم.
 */

export const CLOSURE_MIN_MINUTES = 15;
export const CLOSURE_MAX_DAYS = 90;
export const CLOSURE_MAX_ADVANCE_DAYS = 90;
export const CLOSURE_MESSAGE_MAX = 300;
export const CLOSURE_TIMEZONE = 'Asia/Aden';

export type SellerClosureState = 'scheduled' | 'active' | 'ended' | 'cancelled';

export interface ClosureRowLike {
  id: string;
  sellerId: string;
  startsAt: Date;
  endsAt: Date;
  messageAr: string | null;
  messageEn: string | null;
  cancelledAt: Date | null;
  endedAt: Date | null;
}

/** عرض عام آمن: حالة ومواعيد ورسالة البائع فقط، بلا معرّفات داخلية. */
export interface PublicSellerClosure {
  state: 'scheduled' | 'active';
  startsAt: string;
  endsAt: string;
  messageAr: string | null;
  messageEn: string | null;
  timezone: typeof CLOSURE_TIMEZONE;
}

export function effectiveEndsAt(row: ClosureRowLike): Date {
  return row.endedAt ?? row.endsAt;
}

export function deriveClosureState(
  row: ClosureRowLike,
  now: Date,
): SellerClosureState {
  if (row.cancelledAt) return 'cancelled';
  if (now.getTime() < row.startsAt.getTime()) return 'scheduled';
  if (now.getTime() < effectiveEndsAt(row).getTime()) return 'active';
  return 'ended';
}

export function toPublicClosure(
  row: ClosureRowLike,
  now: Date,
): PublicSellerClosure | null {
  const state = deriveClosureState(row, now);
  if (state !== 'scheduled' && state !== 'active') return null;
  return {
    state,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    messageAr: row.messageAr,
    messageEn: row.messageEn,
    timezone: CLOSURE_TIMEZONE,
  };
}

/** النشط أولاً ثم أقرب مجدول؛ المنتجات لا تُخفى بسبب الإغلاق. */
export function pickPublicClosure(
  rows: ClosureRowLike[],
  now: Date,
): PublicSellerClosure | null {
  const open = rows
    .map((row) => ({ row, pub: toPublicClosure(row, now) }))
    .filter((x): x is { row: ClosureRowLike; pub: PublicSellerClosure } => !!x.pub)
    .sort((a, b) =>
      a.pub.state === b.pub.state
        ? a.row.startsAt.getTime() - b.row.startsAt.getTime()
        : a.pub.state === 'active' ? -1 : 1);
  return open[0]?.pub ?? null;
}

type ClosureReader = {
  sellerClosure: {
    findMany: (args: unknown) => Promise<ClosureRowLike[]>;
  };
};

/** إغلاقات عامة (نشطة/مجدولة) لمجموعة بائعين دفعة واحدة. */
export async function loadPublicClosures(
  reader: ClosureReader,
  sellerIds: string[],
  now: Date = new Date(),
): Promise<Map<string, PublicSellerClosure | null>> {
  const ids = [...new Set(sellerIds.filter(Boolean))];
  const out = new Map<string, PublicSellerClosure | null>(
    ids.map((id) => [id, null]),
  );
  if (ids.length === 0) return out;
  const rows = await reader.sellerClosure.findMany({
    where: {
      sellerId: { in: ids },
      cancelledAt: null,
      endedAt: null,
      endsAt: { gt: now },
    },
    orderBy: [{ startsAt: 'asc' }, { seq: 'asc' }],
  });
  const bySeller = new Map<string, ClosureRowLike[]>();
  for (const row of rows) {
    bySeller.set(row.sellerId, [...(bySeller.get(row.sellerId) ?? []), row]);
  }
  for (const id of ids) {
    out.set(id, pickPublicClosure(bySeller.get(id) ?? [], now));
  }
  return out;
}

export interface ClosedSellerInfo {
  sellerId: string;
  sellerNameAr: string;
  sellerNameEn: string;
  startsAt: string;
  endsAt: string;
  messageAr: string | null;
  messageEn: string | null;
}

/**
 * فرض الإتمام الذري: يقفل صفوف بائعي عناصر الطلب مرتبة ثم يفحص
 * إغلاقاً نشطاً لحظة المعاملة. يُستدعى داخل معاملة إنشاء الطلب
 * قبل حجز مخزون أو كوبون أو محفظة أو نقاط، فالرفض بلا أي أثر.
 * يعيد البائعين المغلقين نشطاً (فارغ = مسموح).
 */
export async function lockSellersAndFindClosed(
  tx: Prisma.TransactionClient,
  sellerIds: string[],
  now: Date,
): Promise<ClosedSellerInfo[]> {
  const ids = [...new Set(sellerIds.filter(Boolean))].sort();
  if (ids.length === 0) return [];
  const sellers = await tx.$queryRaw<Array<{
    id: string; name_ar: string; name_en: string;
  }>>`
    SELECT "id", "name_ar", "name_en" FROM "sellers"
    WHERE "id" IN (${Prisma.join(ids)})
    ORDER BY "id" ASC
    FOR UPDATE`;
  const rows = await tx.sellerClosure.findMany({
    where: {
      sellerId: { in: ids },
      cancelledAt: null,
      endedAt: null,
      startsAt: { lte: now },
      endsAt: { gt: now },
    },
    orderBy: [{ sellerId: 'asc' }, { startsAt: 'asc' }],
  });
  const nameOf = new Map(sellers.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const closed: ClosedSellerInfo[] = [];
  for (const row of rows) {
    if (seen.has(row.sellerId)) continue;
    seen.add(row.sellerId);
    const seller = nameOf.get(row.sellerId);
    closed.push({
      sellerId: row.sellerId,
      sellerNameAr: seller?.name_ar ?? '',
      sellerNameEn: seller?.name_en ?? '',
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      messageAr: row.messageAr,
      messageEn: row.messageEn,
    });
  }
  return closed;
}

/** تنسيق موعد إغلاق بتوقيت عدن لرسائل الخطأ الثنائية. */
export function formatClosureMoment(iso: string, language: 'ar' | 'en'): string {
  return new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'ar-YE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: CLOSURE_TIMEZONE,
  }).format(new Date(iso));
}
