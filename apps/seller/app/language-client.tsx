'use client';
import {
  createContext, useCallback, useContext, useEffect, useMemo,
  useRef, useState, type ReactNode,
} from 'react';
import {
  DEFAULT_LANGUAGE, LANGUAGE_COOKIE, LANGUAGE_PREFERENCE_PATH,
  LANGUAGE_STORAGE_KEY, dirForLanguage, isSupportedLanguage,
  manifestPathForLanguage, parseLanguageCookie, resolveLanguage,
  setCurrentLanguage, translate,
  type AppRole, type Direction, type Language,
} from '@/lib/i18n';

/**
 * الدفعة 43 — مزوّد لغة الواجهة وإعدادها: عربي RTL افتراضياً،
 * إنجليزي LTR قابل للاختيار والحفظ. يبدّل lang/dir فعلياً على
 * عنصر html، ويحفظ للمسجل في حسابه عبر BFF
 * (PUT /api/account/language-preference بمفتاح عدم تكرار،
 * والخادم يفرض ar/en ويعزل كل مستخدم عن غيره)، وللزائر كوكي
 * جهاز غير حساس + localStorage. عند الإقلاع: تفضيل الحساب
 * المسجل يغلب الجهاز، والجهاز يغلب الافتراضي العربي. فشل حفظ
 * الحساب لا يكسر الواجهة: تُطبّق اللغة على الجهاز ويظهر تنبيه
 * صريح، ولا fallback صامت يدّعي حفظاً لم يحدث.
 */
const ROLE: AppRole = 'seller';

type SaveState = 'idle' | 'saving' | 'saved-account' | 'saved-device' | 'failed';

interface LanguageContextValue {
  language: Language;
  dir: Direction;
  role: AppRole;
  t: (key: string, vars?: Record<string, string>) => string;
  setLanguage: (next: Language) => Promise<void>;
  saveState: SaveState;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: DEFAULT_LANGUAGE,
  dir: dirForLanguage(DEFAULT_LANGUAGE),
  role: ROLE,
  t: (key, vars) => translate(DEFAULT_LANGUAGE, key, vars),
  setLanguage: async () => undefined,
  saveState: 'idle',
});

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

function applyToDocument(language: Language): void {
  document.documentElement.lang = language;
  document.documentElement.dir = dirForLanguage(language);
  // الدفعة 51: بيان PWA يتبع اللغة (نفس id/start_url/scope) حتى
  // يعرض التثبيت بعد التبديل الاسم والاختصارات بلغة المستخدم؛
  // اسم أيقونة مثبّتة أصلاً قد لا يتحدّث فوراً بحسب المتصفح.
  const manifestLink = document.querySelector<HTMLLinkElement>(
    'link[rel="manifest"]',
  );
  if (manifestLink) manifestLink.href = manifestPathForLanguage(language);
}

function persistOnDevice(language: Language): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie =
      `${LANGUAGE_COOKIE}=${language}; Path=/; Max-Age=${365 * 24 * 3600}` +
      `; SameSite=Lax${secure}`;
  } catch { /* كوكي معطّل: localStorage وحده */ }
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch { /* تخزين معطّل */ }
}

function deviceLanguage(): Language {
  let local: string | null = null;
  try {
    local = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  } catch { /* تخزين معطّل */ }
  return resolveLanguage({
    cookie: parseLanguageCookie(document.cookie),
    local,
  });
}

export function LanguageProvider({
  children,
  initialLanguage = DEFAULT_LANGUAGE,
}: {
  children: ReactNode;
  /** لغة كوكي الجهاز من الخادم (الدفعة 48) حتى يطابق SSR اختيار الزائر. */
  initialLanguage?: Language;
}) {
  const [language, setLanguageState] = useState<Language>(initialLanguage);
  // لغة العرض الحالية لمكونات البائع العميقة عبر tt (الدفعة 48).
  setCurrentLanguage(language);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const bootedRef = useRef(false);

  const apply = useCallback((next: Language, persist: boolean) => {
    setCurrentLanguage(next);
    setLanguageState(next);
    applyToDocument(next);
    if (persist) persistOnDevice(next);
  }, []);

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    // جهاز أولاً فوراً (زائر أو قبل رد الخادم) ثم حساب مسجل يغلب.
    apply(deviceLanguage(), false);
    let live = true;
    fetch(`/api/${LANGUAGE_PREFERENCE_PATH}`, {
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
    })
      .then(async (r) => {
        if (!r.ok) return; // زائر 401 أو انقطاع: يبقى اختيار الجهاز
        const body = (await r.json().catch(() => null)) as
          | { data?: { language?: unknown } }
          | null;
        const server = body?.data?.language;
        if (live && isSupportedLanguage(server)) apply(server, true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [apply]);

  const setLanguage = useCallback(
    async (next: Language) => {
      if (!isSupportedLanguage(next)) return;
      apply(next, true);
      setSaveState('saving');
      try {
        const key =
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `lang-${Date.now()}`;
        const r = await fetch(`/api/${LANGUAGE_PREFERENCE_PATH}`, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': key,
          },
          body: JSON.stringify({ language: next }),
        });
        if (r.ok) {
          const body = (await r.json().catch(() => null)) as
            | { data?: { language?: unknown } }
            | null;
          if (isSupportedLanguage(body?.data?.language)) {
            apply(body.data.language, true);
          }
          setSaveState('saved-account');
        } else if (r.status === 401 || r.status === 403) {
          // زائر بلا حساب: حفظ جهاز صريح لا ادعاء حفظ حساب.
          setSaveState('saved-device');
        } else {
          setSaveState('failed');
        }
      } catch {
        setSaveState('failed');
      }
    },
    [apply],
  );

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      dir: dirForLanguage(language),
      role: ROLE,
      t: (key, vars) => translate(language, key, vars),
      setLanguage,
      saveState,
    }),
    [language, setLanguage, saveState],
  );

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
}

/** رابط تخطٍّ مترجم (يبقى أول عنصر قابل للتركيز). */
export function SkipLink() {
  const { t } = useLanguage();
  return (
    <a className="skip-link" href="#main">
      {t('common.skip')}
    </a>
  );
}

/**
 * إعداد اللغة الظاهر في كل واجهة (مسجلاً وزائراً): اختيار
 * عربي/إنجليزي فعلي مع حالة حفظ صريحة ونطاق ترجمة صادق.
 */
export function LanguageSettings() {
  const { language, t, setLanguage, saveState } = useLanguage();
  const status =
    saveState === 'saving'
      ? t('common.saving')
      : saveState === 'saved-account'
        ? t('common.savedAccount')
        : saveState === 'saved-device'
          ? t('common.savedDevice')
          : saveState === 'failed'
            ? t('common.saveFailed')
            : '';
  return (
    <section
      className="language-bar"
      aria-label={`${t('common.settings')} — ${t('common.language')}`}
    >
      <span className="language-bar-title">
        {t('common.settings')}: {t('common.language')}
      </span>
      <div
        className="language-options"
        role="radiogroup"
        aria-label={t('common.language')}
      >
        <button
          type="button"
          role="radio"
          aria-checked={language === 'ar'}
          className={language === 'ar' ? 'language-option on' : 'language-option'}
          onClick={() => void setLanguage('ar')}
        >
          {t('common.arabic')}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={language === 'en'}
          className={language === 'en' ? 'language-option on' : 'language-option'}
          onClick={() => void setLanguage('en')}
        >
          {t('common.english')}
        </button>
      </div>
      <span className="language-bar-hint">{t('common.languageHint')}</span>
      <span className="language-bar-hint">{t('common.languageScope')}</span>
      {status ? (
        <span className="language-bar-status" role="status" aria-live="polite">
          {status}
        </span>
      ) : null}
    </section>
  );
}
