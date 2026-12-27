import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_DEEP_KEYS, DEFAULT_LANGUAGE, DICTIONARY, dirForLanguage,
  formatDateTime, formatNumber, formatYer, getCurrentLanguage,
  isSupportedLanguage, localizedLabels, missingTranslationKeys,
  parseLanguageCookie, resolveLanguage, setCurrentLanguage,
  translate, tt,
} from './i18n';
import { PAYMENT_METHOD_LABEL, SHIPMENT_LABEL, yer } from './logic';

/**
 * الدفعة 43: حراسة لغة الواجهة — افتراضي عربي RTL، إنجليزي LTR،
 * قاموس كامل بلا مفاتيح ناقصة، حسم أولوية حساب>جهاز>عربي،
 * كوكي جهاز غير حساس، وربط فعلي في layout/pwa/offline والتنقل
 * الرئيسي (لا ترجمة مدّعاة لكل شاشة عميقة).
 */
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const layout = read('app/layout.tsx');
const languageClient = read('app/language-client.tsx');
const pwaClient = read('app/pwa-client.tsx');
const offline = read('app/offline/offline-client.tsx');
const route = read('app/api/[...path]/route.ts');
const css = read('app/globals.css');

describe('language setting (batch 43)', () => {
  it('العربية افتراضية RTL والإنجليزية LTR وقيم مقيدة ar/en فقط', () => {
    expect(DEFAULT_LANGUAGE).toBe('ar');
    expect(dirForLanguage('ar')).toBe('rtl');
    expect(dirForLanguage('en')).toBe('ltr');
    expect(isSupportedLanguage('ar')).toBe(true);
    expect(isSupportedLanguage('en')).toBe(true);
    for (const bad of ['fr', 'AR', 'en-US', '', null, undefined, 1, {}]) {
      expect(isSupportedLanguage(bad)).toBe(false);
    }
    // الدفعة 50: lang/dir خادمياً من كوكي الجهاز، والعربية افتراضية.
    expect(layout).toContain('<html lang={lang} dir={dir}>');
    expect(layout).toContain('initialLanguage={lang}');
    expect(read('app/server-language.ts'))
      .toContain("return isSupportedLanguage(value) ? value : 'ar'");
  });

  it('القاموس المركزي كامل: كل مفتاح عربي وإنجليزي غير فارغ', () => {
    expect(missingTranslationKeys()).toEqual([]);
    expect(Object.keys(DICTIONARY).length).toBeGreaterThan(90);
    // تنقل الأدوار الأربعة وإعدادات وPWA وانقطاع موجودة فعلاً
    for (const key of [
      'common.settings', 'common.language', 'common.loading',
      'common.retry', 'nav.store.home', 'nav.seller.orders',
      'nav.driver.shipments', 'nav.admin.orders',
      'pwa.installButton', 'pwa.steps.ios-manual',
      'offline.title', 'offline.retry',
    ]) {
      expect(DICTIONARY[key]?.ar.trim()).toBeTruthy();
      expect(DICTIONARY[key]?.en.trim()).toBeTruthy();
      expect(DICTIONARY[key].en).not.toBe(DICTIONARY[key].ar);
    }
  });

  it('الترجمة تبدّل فعلياً والعربية لا تنكسر عند الرجوع إليها', () => {
    expect(translate('ar', 'nav.store.home')).toBe('الرئيسية');
    expect(translate('en', 'nav.store.home')).toBe('Home');
    expect(translate('ar', 'common.settings')).toBe('الإعدادات');
    expect(translate('en', 'common.settings')).toBe('Settings');
    expect(translate('en', 'pwa.installPrompt', { app: 'Yemen Market' }))
      .toContain('Yemen Market');
    expect(translate('ar', 'مفتاح.غير.موجود')).toBe('مفتاح.غير.موجود');
  });

  it('حسم الأولوية: حساب مسجل ثم كوكي جهاز ثم localStorage ثم عربي', () => {
    expect(resolveLanguage({ server: 'en', cookie: 'ar', local: 'ar' })).toBe('en');
    expect(resolveLanguage({ server: 'fr', cookie: 'en', local: 'ar' })).toBe('en');
    expect(resolveLanguage({ cookie: 'x', local: 'en' })).toBe('en');
    expect(resolveLanguage({})).toBe('ar');
    expect(resolveLanguage({ server: null, cookie: null, local: null })).toBe('ar');
  });

  it('كوكي الجهاز ym_lang غير حساس ويُرفض غير المدعوم', () => {
    expect(parseLanguageCookie('ym_lang=en; other=1')).toBe('en');
    expect(parseLanguageCookie('other=1; ym_lang=ar')).toBe('ar');
    expect(parseLanguageCookie('ym_lang=fr')).toBeNull();
    expect(parseLanguageCookie('ym_lang=')).toBeNull();
    expect(parseLanguageCookie('')).toBeNull();
    expect(parseLanguageCookie(null)).toBeNull();
  });

  it('الحفظ فعلي: html lang/dir وكوكي وlocalStorage وحساب عبر BFF بعدم تكرار', () => {
    expect(languageClient).toContain('document.documentElement.lang');
    expect(languageClient).toContain('document.documentElement.dir');
    expect(languageClient).toContain('LANGUAGE_COOKIE');
    expect(languageClient).toContain('localStorage.setItem(LANGUAGE_STORAGE_KEY');
    expect(languageClient).toContain("method: 'PUT'");
    expect(languageClient).toContain("'idempotency-key'");
    expect(languageClient).toContain('LANGUAGE_PREFERENCE_PATH');
    // زائر/فشل حفظ صريحان لا ادعاء صامت
    expect(languageClient).toContain('saved-device');
    expect(languageClient).toContain('saveFailed');
    expect(layout).toContain('LanguageProvider');
    expect(layout).toContain('LanguageSettings');
    expect(layout).toContain('SkipLink');
  });

  it('BFF يسمح بمسار تفضيل اللغة ضمن قائمة السماح فقط', () => {
    expect(route).toContain('account');
  });

  it('PWA والانقطاع يستعملان القاموس لا نصاً عربياً ثابتاً وحده', () => {
    expect(pwaClient).toContain('useLanguage');
    expect(pwaClient).toContain("t('pwa.installButton')");
    expect(pwaClient).toContain("t('pwa.updateNow')");
    expect(offline).toContain('useLanguage');
    expect(offline).toContain("t('offline.title')");
  });

  it('CSS شريط اللغة موجود والتخطيط منطقي الاتجاه بلا كسر عربي', () => {
    expect(css).toContain('.language-bar');
    expect(css).toContain('.language-option');
    // لا محاذاة فيزيائية تثبّت الاتجاه ضد LTR
    expect(css).not.toContain('text-align:right');
    expect(css).not.toContain('text-align:left');
  });
});

/**
 * الدفعة 50: ترجمة إنجليزية عميقة لشاشات الإدارة — قاموس admin.*
 * كامل بلا ناقص وبلا عربية في الإنجليزية، تطبيق فعلي في المكونات،
 * مفاتيح مشتركة متطابقة مع متجر/بائع/سائق وعدم تسرب admin.* أو
 * مفاتيح الأدوار الأخرى، وتنسيق أرقام/عملة/تواريخ. باكتمالها
 * صارت شاشات الأدوار الأربعة العميقة مترجمة، وتبقى بيانات ورسائل
 * خادم ونصوص سياسات مسودة عربية بصدق.
 */
describe('deep admin translation (batch 50)', () => {
  it('قاموس الإدارة العميق كامل: مفاتيح عربي/إنجليزي بلا ناقص', () => {
    expect(ADMIN_DEEP_KEYS.length).toBeGreaterThan(2400);
    expect(missingTranslationKeys()).toEqual([]);
    for (const key of ADMIN_DEEP_KEYS) {
      const entry = DICTIONARY[key];
      expect(entry.ar.trim(), key).toBeTruthy();
      expect(entry.en.trim(), key).toBeTruthy();
      expect(/[\u0600-\u06FF]/.test(entry.en), key).toBe(false);
      expect(/[\u0600-\u06FF]/.test(entry.ar), key).toBe(true);
      const vars = (text: string) =>
        [...text.matchAll(/\{v\d+\}/g)].map((m) => m[0]).sort();
      expect(vars(entry.en), key).toEqual(vars(entry.ar));
    }
  });

  it('كل أقسام الإدارة ممثلة بمفاتيحها', () => {
    for (const area of [
      'app', 'operations', 'readiness', 'reports', 'risk', 'tasks',
      'scheduler', 'catalog', 'content-admin', 'content',
      'delivery-fees', 'promotions', 'loyalty', 'wallet', 'referrals',
      'onboarding', 'inventory', 'invoices', 'after-sales', 'support',
      'return-pickups', 'regions', 'staff', 'notifications',
      'security', 'labels', 'common',
    ]) {
      expect(
        ADMIN_DEEP_KEYS.some((key) => key.startsWith(`admin.${area}.`)),
        area,
      ).toBe(true);
    }
    expect(translate('en', 'admin.app.enter-console')).toBe('Enter console');
    expect(translate('ar', 'admin.app.enter-console')).toBe('دخول اللوحة');
    expect(translate('en', 'admin.app.no-shipments-yet-assign-a-driver-to-a'))
      .toContain('No shipments yet');
    expect(translate('en', 'admin.labels.on-delivery')).toBe('On delivery');
  });

  it('التطبيق فعلي في مكونات الإدارة العميقة لا قاموساً وحده', () => {
    const deepFiles = [
      'app/page.tsx', 'app/operations.tsx', 'app/ops-readiness.tsx',
      'app/reports.tsx', 'app/risk.tsx', 'app/tasks.tsx',
      'app/scheduler.tsx', 'app/catalog-admin.tsx',
      'app/content-admin.tsx', 'app/content.tsx',
      'app/delivery-fees.tsx', 'app/promotions.tsx', 'app/loyalty.tsx',
      'app/wallet.tsx', 'app/referrals.tsx', 'app/onboarding.tsx',
      'app/inventory.tsx', 'app/invoices.tsx', 'app/after-sales.tsx',
      'app/support.tsx', 'app/return-pickups.tsx', 'app/regions.tsx',
      'app/staff.tsx', 'app/notification-center.tsx',
      'app/account-security.tsx', 'lib/logic.ts',
    ];
    let calls = 0;
    for (const file of deepFiles) {
      const source = read(file);
      const found = source.match(/tt\('admin\./g)?.length ?? 0;
      expect(found, file).toBeGreaterThan(0);
      calls += found;
      if (file.startsWith('app/')) expect(source, file).toContain('useLanguage');
    }
    expect(calls).toBeGreaterThan(2000);
    const contentPage = read('app/content/[slug]/page.tsx');
    expect(contentPage).toContain('await serverT()');
    expect(contentPage).toContain("t('admin.");
    expect(read('app/server-language.ts')).toContain('LANGUAGE_COOKIE');
    expect(languageClient).toContain('setCurrentLanguage(next)');
  });

  it('المفاتيح المشتركة متطابقة في متجر/بائع/سائق وadmin.* للإدارة وحدها ومفاتيح الأدوار لأصحابها', () => {
    const shared = Object.keys(DICTIONARY).filter(
      (key) => !key.startsWith('admin.'),
    );
    expect(shared.length).toBe(154); // +4 nav دفعات 70-71 // +nav.admin.storeClosures (69) // +nav.*.questions/productQuestions (الدفعة 56)
    for (const app of ['store', 'seller', 'driver']) {
      const other = readFileSync(
        join(root, '..', app, 'lib', 'i18n.ts'), 'utf8',
      );
      for (const key of shared) {
        expect(other, `${app}:${key}`).toContain(`'${key}':`);
      }
      expect(other, app).not.toContain("'admin.app.");
      expect(other, app).not.toContain('ADMIN_DEEP_KEYS');
      expect(other, app).toContain(DICTIONARY['common.languageScope'].ar);
      expect(other, app).toContain(DICTIONARY['common.languageScope'].en);
    }
    const own = read('lib/i18n.ts');
    expect(own).not.toContain("'store.app.");
    expect(own).not.toContain("'seller.app.");
    expect(own).not.toContain("'driver.app.");
    expect(own).not.toContain('STORE_DEEP_KEYS');
    expect(own).not.toContain('SELLER_DEEP_KEYS');
    expect(own).not.toContain('DRIVER_DEEP_KEYS');
  });

  it('التبديل فعلي: tt وتسميات الحالة ترجع عربية كاملة', () => {
    try {
      setCurrentLanguage('en');
      expect(getCurrentLanguage()).toBe('en');
      expect(tt('nav.admin.orders')).toBe('Orders');
      expect(SHIPMENT_LABEL.assigned).toBe('Assigned');
      expect(PAYMENT_METHOD_LABEL.cod).toBe('On delivery');
      expect(localizedLabels({ x: 'nav.admin.orders' }).x).toBe('Orders');
      setCurrentLanguage('ar');
      expect(tt('nav.admin.orders')).toBe('الطلبات');
      expect(SHIPMENT_LABEL.assigned).toBe('تم التعيين');
      expect(PAYMENT_METHOD_LABEL.cod).toBe('عند الاستلام');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('تنسيق أرقام وعملة وتواريخ بحسب اللغة دون تغيير القيم', () => {
    expect(formatYer(1234, 'en')).toBe('1,234 YER');
    expect(formatYer(1234, 'ar')).toContain('ر.ي');
    expect(yer(9500, 'en')).toBe('9,500 YER');
    expect(formatNumber(1234, 'en')).toBe('1,234');
    expect(formatDateTime('2026-12-21T10:00:00Z', 'en')).toContain('2026');
    expect(formatDateTime('2026-12-21T10:00:00Z', 'ar')).toContain('٢٠٢٦');
  });

  it('حدود صادقة: اكتمال الأدوار الأربعة مع بقاء محتوى وبيانات وخادم عربية', () => {
    expect(DICTIONARY['common.languageScope'].en)
      .toContain('deep screens for all four roles');
    expect(DICTIONARY['common.languageScope'].en).toContain('admin:');
    expect(DICTIONARY['common.languageScope'].en).toContain('remain in Arabic');
    expect(translate('en', 'admin.common.content-arabic-note'))
      .toContain('remains in Arabic');
    expect(translate('en', 'admin.common.data-arabic-note'))
      .toContain('server messages remain');
  });
});
