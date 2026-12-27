import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
import { buildSavedSearchBody } from './logic';

/** الدفعة 67: بحث محفوظ بتنبيه منتج مطابق في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store saved searches (batch 67)', () => {
  it('نص صريح: أول نشر مطابق وحده وبلا أثر رجعي ولا SMS', () => {
    const note = DICTIONARY['store.savedSearches.subtitle'];
    expect(note.ar).toContain('أول نشر منتج جديد مطابق');
    expect(note.ar).toContain('لا تنبيه عن منتجات منشورة قبل الحفظ');
    expect(note.ar).toContain('لا SMS');
    expect(note.en).toContain('first published');
    expect(note.en).toContain('no SMS');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
    for (const key of Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.savedSearches.'))) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('جسم النموذج: فارغ null صريح ومديرية بلا محافظة تسقط', () => {
    expect(buildSavedSearchBody({
      name: ' قهوة ', query: ' بن ', categoryId: '',
      governorateCode: '', districtCode: 'al-thawrah',
      minPriceYer: '', maxPriceYer: '5000', minRating: '4',
      inStockOnly: true,
    })).toEqual({
      name: 'قهوة', query: 'بن', categoryId: null,
      governorateCode: null, districtCode: null,
      minPriceYer: null, maxPriceYer: 5000, minRating: 4,
      inStockOnly: true,
    });
  });

  it('قسم وتنقل ورابط إشعار عبر BFF customer القائم', () => {
    const section = read('app/saved-searches.tsx');
    expect(section).toContain('customer/saved-searches');
    expect(section).toContain("method: 'PATCH'");
    expect(section).toContain("method: 'DELETE'");
    const app = read('app/store-app.tsx');
    expect(app).toContain('savedSearches');
    expect(app).toContain("link.startsWith('/saved-searches')");
  });
});
