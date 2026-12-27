import { cookies } from 'next/headers';
import {
  LANGUAGE_COOKIE,
  dirForLanguage,
  isSupportedLanguage,
  translate,
  type Direction,
  type Language,
} from '@/lib/i18n';

/**
 * الدفعة 47 — لغة صفحات الخادم (منتج/متجر/تصنيف/محتوى وlayout):
 * تُقرأ من كوكي الجهاز غير الحساس ym_lang وحده (قيمة ar/en فقط)،
 * فيطابق SSR اختيار الزائر LTR/RTL ونصوص الواجهة العميقة.
 * تفضيل الحساب المسجل يبقى يغلب على العميل بعد الإقلاع كما في
 * الدفعة 43، ويُحفظ في الكوكي أيضاً فينعكس على SSR التالي.
 */
export async function serverLanguage(): Promise<Language> {
  const value = (await cookies()).get(LANGUAGE_COOKIE)?.value;
  return isSupportedLanguage(value) ? value : 'ar';
}

export async function serverT(): Promise<{
  lang: Language;
  dir: Direction;
  t: (key: string, vars?: Record<string, string>) => string;
}> {
  const lang = await serverLanguage();
  return {
    lang,
    dir: dirForLanguage(lang),
    t: (key, vars) => translate(lang, key, vars),
  };
}
