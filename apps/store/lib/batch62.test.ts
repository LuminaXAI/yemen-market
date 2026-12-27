import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 62: تنبيه انخفاض سعر أسطر القوائم المحفوظة في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store saved-list price-drop note (batch 62)', () => {
  it('نص انخفاض دون سعر الحفظ وإعادة التسليح صريح عربي/إنجليزي', () => {
    const note = DICTIONARY['store.savedLists.priceDropNote'];
    expect(note.ar).toContain('أقل من سعره عند الحفظ');
    expect(note.ar).toContain('يعيد التسليح');
    expect(note.ar).toContain('الكوبونات والعروض ليست سعراً أساسياً');
    expect(note.en).toContain('below its price when saved');
    expect(note.en).toContain('re-arms');
    expect(note.en).toContain('Coupons and promotions are not the base price');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
  });

  it('قسم القوائم يعرض النص ورابط إشعار المنتج/القوائم يعمل', () => {
    const section = read('app/saved-lists.tsx');
    expect(section).toContain("tt('store.savedLists.priceDropNote')");
    const app = read('app/store-app.tsx');
    expect(app).toContain("link.startsWith('/products/')");
    expect(app).toContain("link.startsWith('/saved-lists')");
  });
});
