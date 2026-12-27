import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DICTIONARY, dataListTextFor, dataText, dataTextFor,
  manifestPathForLanguage, setCurrentLanguage,
} from './i18n';
import { isCacheableStaticPath } from './pwa';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const ARABIC = /[\u0600-\u06FF]/;

/** الدفعة 51: بيانات ثنائية فعلية مع fallback عربي وبيان PWA بلغة المستخدم. */
describe('batch51 data language + manifest (driver)', () => {
  it('dataTextFor: إنجليزي موجود، وغيابه/فراغه fallback عربي صريح', () => {
    expect(dataTextFor('en', 'عسل صنعاء', 'Sanaa Honey')).toBe('Sanaa Honey');
    expect(dataTextFor('en', 'عسل صنعاء', '')).toBe('عسل صنعاء');
    expect(dataTextFor('en', 'عسل صنعاء', '   ')).toBe('عسل صنعاء');
    expect(dataTextFor('en', 'عسل صنعاء', null)).toBe('عسل صنعاء');
    expect(dataTextFor('en', 'عسل صنعاء', undefined)).toBe('عسل صنعاء');
    expect(dataTextFor('ar', 'عسل صنعاء', 'Sanaa Honey')).toBe('عسل صنعاء');
    expect(dataTextFor('en', '', 'Sanaa Honey')).toBe('Sanaa Honey');
    expect(dataTextFor('ar', null, 'Sanaa Honey')).toBe('Sanaa Honey');
    expect(dataTextFor('en', null, null)).toBe('');
  });

  it('التبديل فعلي في dataText ومسار التصنيف ثم الرجوع عربياً', () => {
    try {
      setCurrentLanguage('en');
      expect(dataText('بهارات', 'Spices')).toBe('Spices');
      expect(dataText('بهارات', '')).toBe('بهارات');
      expect(dataListTextFor('en', ['غذائية', 'بهارات'], ['Food', 'Spices']))
        .toBe('Food → Spices');
      expect(dataListTextFor('en', ['غذائية'], [])).toBe('غذائية');
      setCurrentLanguage('ar');
      expect(dataText('بهارات', 'Spices')).toBe('بهارات');
      expect(dataListTextFor('ar', ['غذائية', 'بهارات'], ['Food', 'Spices']))
        .toBe('غذائية ← بهارات');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('مواضع عرض ممثلة للدور تستخدم الحقل الإنجليزي فعلياً', () => {
    const checks: [string, string][] = [
      ['app/driver-app.tsx', 'dataText(i.productNameAr, i.productNameEn)'],
      ['app/return-pickups.tsx', 'dataText(i.productNameAr, i.productNameEn)'],
      ['app/onboarding.tsx', 'dataText(data.track.titleAr, data.track.titleEn)'],
      ['app/notification-center.tsx', 'dataText(n.bodyAr, n.bodyEn)'],
      ['app/reports.tsx', 'dataText(l.labelAr, l.labelEn)'],
    ];
    for (const [file, needle] of checks) {
      expect(read(file), file).toContain(needle);
    }
  });

  it('حدود صادقة: جسم محتوى ورسالة خادم وسبب تدقيق لا تُبدَّل', () => {
    const content = read('app/content/[slug]/page.tsx');
    expect(content).toContain('dataTextFor(lang, item.seo.titleAr, item.titleEn)');
    expect(content).toContain('item.bodyHtmlAr');
    expect(content).not.toContain('bodyHtmlEn');
    const scope = DICTIONARY['common.languageScope'];
    expect(scope.en).toContain('explicitly falling back to Arabic');
    expect(scope.en).toContain('PWA install manifest');
    expect(scope.en).toContain('remain in Arabic');
    expect(scope.ar).toContain('ترجع للعربية صراحة');
  });

  it('بيان إنجليزي بنفس هوية التثبيت وروابط الاختصارات والأيقونات', () => {
    const ar = JSON.parse(read('public/manifest.webmanifest'));
    const en = JSON.parse(read('public/manifest.en.webmanifest'));
    expect(en.lang).toBe('en');
    expect(en.dir).toBe('ltr');
    expect(ar.lang).toBe('ar');
    expect(ar.dir).toBe('rtl');
    for (const key of ['id', 'start_url', 'scope', 'display', 'orientation',
      'theme_color', 'background_color', 'categories', 'icons']) {
      expect(en[key], key).toEqual(ar[key]);
    }
    expect(en.shortcuts.map((s: { url: string }) => s.url))
      .toEqual(ar.shortcuts.map((s: { url: string }) => s.url));
    const enText = [en.name, en.short_name, en.description,
      ...en.shortcuts.flatMap((s: { name: string; short_name: string }) =>
        [s.name, s.short_name])].join(' ');
    expect(enText).not.toMatch(ARABIC);
    expect(manifestPathForLanguage('en')).toBe('/manifest.en.webmanifest');
    expect(manifestPathForLanguage('ar')).toBe('/manifest.webmanifest');
    expect(isCacheableStaticPath('/manifest.en.webmanifest')).toBe(true);
    expect(isCacheableStaticPath('/manifest.webmanifest')).toBe(true);
    const layout = read('app/layout.tsx');
    expect(layout).toContain('manifestPathForLanguage(lang)');
    const client = read('app/language-client.tsx');
    expect(client).toContain('manifestPathForLanguage');
    const sw = read('public/sw.js');
    expect(sw).toContain('/manifest.en.webmanifest');
    expect(sw).toContain('/manifest.webmanifest');
  });
});
