import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LANGUAGE, DICTIONARY, STORE_DEEP_KEYS, dirForLanguage,
  formatDateTime, formatNumber, formatYer, getCurrentLanguage,
  isSupportedLanguage, localizedLabels, missingTranslationKeys,
  parseLanguageCookie, resolveLanguage, setCurrentLanguage, translate, tt,
} from './i18n';
import { ORDER_LABEL, PAYMENT_METHOD_LABEL, sortOptions, stockLabel } from './logic';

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
    // الدفعة 47: lang/dir خادمياً من كوكي الجهاز، والعربية افتراضية.
    expect(layout).toContain('<html lang={lang} dir={dir}>');
    expect(layout).toContain('initialLanguage={lang}');
    expect(read('app/server-language.ts')).toContain("return isSupportedLanguage(value) ? value : 'ar'");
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
 * الدفعة 47: ترجمة إنجليزية عميقة لشاشات متجر العميل — قاموس
 * store.* كامل بلا ناقص وبلا عربية في الإنجليزية، تطبيق فعلي في
 * المكونات، مفاتيح مشتركة متطابقة مع بائع/سائق/إدارة، وتنسيق
 * أرقام/عملة/تواريخ بحسب اللغة دون تغيير قيم.
 */
describe('deep store translation (batch 47)', () => {
  it('قاموس المتجر العميق كامل: أكثر من ألف مفتاح عربي/إنجليزي بلا ناقص', () => {
    expect(STORE_DEEP_KEYS.length).toBeGreaterThan(1000);
    expect(missingTranslationKeys()).toEqual([]);
    for (const key of STORE_DEEP_KEYS) {
      const entry = DICTIONARY[key];
      expect(entry.ar.trim(), key).toBeTruthy();
      expect(entry.en.trim(), key).toBeTruthy();
      // لا عربية في النص الإنجليزي لشاشات النطاق.
      expect(/[\u0600-\u06FF]/.test(entry.en), key).toBe(false);
      // العربية الأصلية محفوظة (رجوع RTL كامل بلا كسر).
      expect(/[\u0600-\u06FF]/.test(entry.ar), key).toBe(true);
      // عناصر نائبة متطابقة بين اللغتين.
      const vars = (text: string) =>
        [...text.matchAll(/\{v\d+\}/g)].map((m) => m[0]).sort();
      expect(vars(entry.en), key).toEqual(vars(entry.ar));
    }
  });

  it('كل شاشات النطاق ممثلة بمفاتيحها: رئيسية ومنتج وسلة وطلبات ودعم ومحفظة وأمان', () => {
    for (const area of [
      'app', 'product', 'category', 'storePage', 'content', 'invoices',
      'notifications', 'support', 'wallet', 'referrals', 'loyalty',
      'security', 'afterSales', 'labels', 'common',
    ]) {
      expect(
        STORE_DEEP_KEYS.some((key) => key.startsWith(`store.${area}.`)),
        area,
      ).toBe(true);
    }
    // عيّنات حاسمة: إتمام COD/تحويل، OTP، تتبع، فارغ/خطأ.
    expect(translate('en', 'store.app.cash-on-delivery')).toBe('Cash on delivery');
    expect(translate('ar', 'store.app.cash-on-delivery')).toBe('دفع عند الاستلام');
    expect(translate('en', 'store.app.customer-sign-in-with-phone-number'))
      .toContain('sign-in');
    expect(translate('en', 'store.app.your-cart-is-empty-start-with'))
      .toContain('cart is empty');
  });

  it('التطبيق فعلي في مكونات المتجر العميقة لا قاموساً وحده', () => {
    const deepFiles = [
      'app/store-app.tsx', 'app/account-security.tsx', 'app/after-sales.tsx',
      'app/content.tsx', 'app/invoices.tsx', 'app/loyalty.tsx',
      'app/notification-center.tsx', 'app/referrals.tsx', 'app/support.tsx',
      'app/wallet.tsx', 'app/products/[id]/product-actions.tsx',
      'app/products/[id]/review-report.tsx', 'lib/logic.ts',
    ];
    let calls = 0;
    for (const file of deepFiles) {
      const source = read(file);
      const found = source.match(/tt\('store\./g)?.length ?? 0;
      expect(found, file).toBeGreaterThan(0);
      calls += found;
    }
    expect(calls).toBeGreaterThan(800);
    // صفحات خادم SEO بلغة كوكي صريحة.
    for (const file of [
      'app/categories/[slug]/page.tsx', 'app/products/[id]/page.tsx',
      'app/stores/[slug]/page.tsx', 'app/content/[slug]/page.tsx',
    ]) {
      const source = read(file);
      expect(source, file).toContain('await serverT()');
      expect(source, file).toContain("t('store.");
    }
    expect(read('app/server-language.ts')).toContain('LANGUAGE_COOKIE');
    expect(languageClient).toContain('setCurrentLanguage(next)');
  });

  it('المفاتيح المشتركة متطابقة في بائع/سائق/إدارة وstore.* اختلاف مقصود للمتجر وحده', () => {
    const shared = Object.keys(DICTIONARY).filter(
      (key) => !key.startsWith('store.'),
    );
    expect(shared.length).toBeGreaterThan(90);
    for (const app of ['seller', 'driver', 'admin']) {
      const other = readFileSync(
        join(root, '..', app, 'lib', 'i18n.ts'), 'utf8',
      );
      for (const key of shared) {
        expect(other, `${app}:${key}`).toContain(`'${key}':`);
      }
      // لا مفاتيح متجر عميقة في قواميس الأدوار الأخرى.
      expect(other, app).not.toContain("'store.app.");
      expect(other, app).not.toContain('STORE_DEEP_KEYS');
    }
  });

  it('التبديل فعلي: tt وتسميات الحالة وخيارات الترتيب ترجع عربية كاملة', () => {
    try {
      setCurrentLanguage('en');
      expect(getCurrentLanguage()).toBe('en');
      expect(tt('nav.store.orders')).toBe('My orders');
      expect(ORDER_LABEL.confirmed).toBe('Confirmed');
      expect(PAYMENT_METHOD_LABEL.cod).toBe('Cash on delivery');
      expect(sortOptions()[1][1]).toBe('Highest rated');
      expect(localizedLabels({ x: 'nav.store.orders' }).x).toBe('My orders');
      setCurrentLanguage('ar');
      expect(tt('nav.store.orders')).toBe('طلباتي');
      expect(ORDER_LABEL.confirmed).toBe('مؤكد');
      expect(PAYMENT_METHOD_LABEL.cod).toBe('الدفع عند الاستلام');
      expect(sortOptions()[1][1]).toBe('الأعلى تقييماً');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('تنسيق أرقام وعملة وتواريخ بحسب اللغة دون تغيير القيم', () => {
    expect(formatYer(1234, 'en')).toBe('1,234 YER');
    expect(formatYer(1234, 'ar')).toContain('ر.ي');
    expect(formatNumber(1234, 'en')).toBe('1,234');
    expect(formatDateTime('2026-12-21T10:00:00Z', 'en')).toContain('2026');
    expect(formatDateTime('2026-12-21T10:00:00Z', 'ar')).toContain('٢٠٢٦');
    const product = {
      id: 'p', sku: 's', categoryId: 'c', sellerId: 's', nameAr: 'عسل',
      nameEn: 'Honey', descriptionAr: '', descriptionEn: '', priceYer: 100,
      variants: [{ id: 'v', sku: 'v', nameAr: 'x', nameEn: 'x', priceDeltaYer: 0, stock: 0, attributes: {} }],
      tags: [], isDemo: true, images: [],
    };
    expect(stockLabel(product as never, 'en')).toBe('Out of stock');
    expect(stockLabel(product as never, 'ar')).toBe('نفد المخزون');
  });

  it('حدود صادقة: محتوى وسياسات وبيانات ورسائل خادم تبقى عربية موثقة', () => {
    expect(DICTIONARY['common.languageScope'].en).toContain('deep screens for all four roles');
    expect(DICTIONARY['common.languageScope'].en).toContain('remain in Arabic');
    expect(translate('en', 'store.common.content-arabic-note'))
      .toContain('remains in Arabic');
    expect(translate('en', 'store.common.data-arabic-note'))
      .toContain('server messages remain');
    // أسباب تدقيق ترسل للخادم تبقى عربية قانونية لا نص واجهة.
    expect(read('app/after-sales.tsx')).toContain("reason: 'أعدت توليد رمز الاستلام بنفسي'");
  });
});
