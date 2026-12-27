/**
 * الدفعة 56: تنقية نصوص أسئلة المنتج وإجاباتها وبلاغاتها.
 * النص يبقى كما كتبه صاحبه (عربياً أو إنجليزياً، بلا ترجمة
 * مدعاة) لكن: لا وسوم HTML، لا حروف تحكم، لا بيانات تواصل
 * صريحة (بريد/رابط/هاتف/حساب اجتماعي) حتى يبقى التواصل
 * داخل المنصة، وحدود طول معلنة. الرفض صريح برسالة ثنائية
 * في الخدمة، لا حذف صامت يغيّر معنى السؤال.
 */

export const QUESTION_MIN = 3;
export const QUESTION_MAX = 500;
export const ANSWER_MIN = 2;
export const ANSWER_MAX = 1000;
export const REPORT_DETAILS_MIN = 3;
export const REPORT_DETAILS_MAX = 1000;
export const MODERATION_REASON_MIN = 3;
export const MODERATION_REASON_MAX = 500;
/** حدود سبام تشغيلية معلنة (ليست قراراً تجارياً). */
export const MAX_PENDING_PER_PRODUCT = 3;
export const MAX_QUESTIONS_PER_DAY = 20;

export type TextProblem =
  | 'not_text'
  | 'too_short'
  | 'too_long'
  | 'html'
  | 'contact';

const HTML_TAG = /<\/?[a-zA-Z][^>]*>/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/;
const URL_LIKE =
  /(https?:\/\/|www\.)[^\s]+|\b[a-zA-Z0-9-]+\.(com|net|org|io|me|ye|sa|ae|info|site|online|link|app|store|shop)\b/i;
const SOCIAL_HANDLE = /(^|\s)@[a-zA-Z0-9_]{3,}/;

/** أرقام عربية مشرقية/مغربية إلى غربية لكشف الهاتف المموه بها. */
function westernDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const base = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - base);
  });
}

/**
 * هاتف صريح: سلسلة أرقام (بفواصل مسافة/شرطة/أقواس اختيارية
 * وبادئة + اختيارية) مجموع أرقامها 9 فأكثر — رقم يمني كامل
 * أو دولي. أسعار حتى 8 أرقام وقياسات قصيرة لا تُحظر.
 */
function hasPhoneLike(text: string): boolean {
  const normalized = westernDigits(text);
  for (const match of normalized.matchAll(/\+?\d[\d\s().-]{6,}\d/g)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 9) return true;
  }
  return false;
}

export function hasContactInfo(text: string): boolean {
  return (
    EMAIL.test(text)
    || URL_LIKE.test(text)
    || SOCIAL_HANDLE.test(text)
    || hasPhoneLike(text)
  );
}

/**
 * تنقية وفحص نص واحد. يعيد النص المنقى (فراغات مضغوطة،
 * بلا حروف تحكم) أو سبب الرفض. لا تُزال الوسوم صامتاً:
 * وجود وسم HTML رفض صريح حتى لا يتغير معنى ما كُتب.
 */
export function cleanQuestionText(
  value: unknown,
  min: number,
  max: number,
): { text: string } | { problem: TextProblem } {
  if (typeof value !== 'string') return { problem: 'not_text' };
  if (HTML_TAG.test(value)) return { problem: 'html' };
  const text = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < min) return { problem: 'too_short' };
  if (text.length > max) return { problem: 'too_long' };
  if (hasContactInfo(text)) return { problem: 'contact' };
  return { text };
}

/** بصمة مقارنة التكرار: حالة/فراغات/تشكيل عربي لا يصنع سؤالاً جديداً. */
export function normalizedForDuplicate(text: string): string {
  return westernDigits(text)
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
