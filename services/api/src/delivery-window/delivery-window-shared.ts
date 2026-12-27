import { HttpStatus } from '@nestjs/common';
import { bilingualError } from '../common/errors';

/**
 * الدفعة 72: نافذة توصيل مفضلة يختارها العميل (تاريخ
 * وصباح/ظهر/مساء/أي وقت) تُلتقط لقطةً في الطلب عند
 * الإتمام المباشر ومن السلة، ويعدّلها العميل قبل إرسال
 * الشحنة. تفضيل معلن لا وعد موعد ولا رسم ولا سعة محجوزة؛
 * يغلق فجوة تقرير 28 (لا نافذة محفوظة) دون قرار مالك
 * لمواعيد تشغيل: النوافذ وصفية عامة لا جدول سائقين.
 */
export const DELIVERY_WINDOW_CODES = [
  'morning', 'afternoon', 'evening', 'any',
] as const;
export type DeliveryWindowCode =
  (typeof DELIVERY_WINDOW_CODES)[number];

export interface DeliveryWindow {
  date: string;
  code: DeliveryWindowCode;
}

export const WINDOW_LABELS: Record<
  DeliveryWindowCode, { ar: string; en: string }
> = {
  morning: { ar: 'صباحاً', en: 'Morning' },
  afternoon: { ar: 'ظهراً/عصراً', en: 'Afternoon' },
  evening: { ar: 'مساءً', en: 'Evening' },
  any: { ar: 'أي وقت', en: 'Any time' },
};

/** تاريخ اليوم بتوقيت عدن بصيغة YYYY-MM-DD. */
export function adenToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Aden',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function bad(code: string, ar: string, en: string) {
  return bilingualError(HttpStatus.BAD_REQUEST, code, ar, en);
}

/**
 * تحقق صارم: كائن {date, code} فقط، تاريخ حقيقي من اليوم
 * (عدن) حتى 14 يوماً، ورمز معروف. undefined/null = بلا
 * اختيار. يعيد undefined عند الغياب.
 */
export function parseDeliveryWindow(
  value: unknown,
): DeliveryWindow | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw bad('INVALID_DELIVERY_WINDOW',
      'نافذة التوصيل المفضلة غير صالحة',
      'Invalid preferred delivery window');
  }
  const dto = value as Record<string, unknown>;
  for (const key of Object.keys(dto)) {
    if (!['date', 'code'].includes(key)) {
      throw bad('UNKNOWN_FIELD', `حقل غير معروف: ${key}`,
        `Unknown field: ${key}`);
    }
  }
  if (typeof dto.code !== 'string'
    || !(DELIVERY_WINDOW_CODES as readonly string[]).includes(dto.code)) {
    throw bad('INVALID_DELIVERY_WINDOW',
      'نافذة التوصيل: صباحاً أو ظهراً أو مساءً أو أي وقت',
      'Delivery window must be morning, afternoon, evening or any');
  }
  if (typeof dto.date !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(dto.date)) {
    throw bad('INVALID_DELIVERY_WINDOW_DATE',
      'تاريخ نافذة التوصيل غير صالح',
      'Invalid delivery window date');
  }
  const parsed = new Date(`${dto.date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== dto.date) {
    throw bad('INVALID_DELIVERY_WINDOW_DATE',
      'تاريخ نافذة التوصيل غير حقيقي',
      'Delivery window date is not a real date');
  }
  const today = adenToday();
  const max = new Date(`${today}T00:00:00Z`);
  max.setUTCDate(max.getUTCDate() + 14);
  if (dto.date < today || dto.date > max.toISOString().slice(0, 10)) {
    throw bad('INVALID_DELIVERY_WINDOW_DATE',
      'تاريخ نافذة التوصيل من اليوم حتى 14 يوماً',
      'Delivery window date must be today through 14 days ahead');
  }
  return { date: dto.date, code: dto.code as DeliveryWindowCode };
}

export function presentDeliveryWindow(
  date: string | null | undefined,
  code: string | null | undefined,
) {
  if (!date || !code) return undefined;
  const label = WINDOW_LABELS[code as DeliveryWindowCode];
  if (!label) return undefined;
  return {
    date,
    code: code as DeliveryWindowCode,
    labelAr: label.ar,
    labelEn: label.en,
    noteAr: 'تفضيل عميل معلن لا وعد موعد مضمون',
    noteEn: 'Customer preference, not a guaranteed time promise',
  };
}
