import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 61: تنبيه عودة مخزون أسطر القوائم المحفوظة في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store saved-list back-in-stock note (batch 61)', () => {
  it('نص عودة مخزون المتغير المحفوظ صريح عربي/إنجليزي بلا SMS', () => {
    const note = DICTIONARY['store.savedLists.backInStockNote'];
    expect(note.ar).toContain('إشعار داخلي واحد');
    expect(note.ar).toContain('لا SMS');
    expect(note.en).toContain('one in-app notification');
    expect(note.en).toContain('no SMS');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
  });

  it('قسم القوائم يعرض النص ورابط إشعار المنتج/القوائم يعمل', () => {
    const section = read('app/saved-lists.tsx');
    expect(section).toContain("tt('store.savedLists.backInStockNote')");
    const app = read('app/store-app.tsx');
    // رابط صفحة المنتج يفتحها، ورابط قوائمي يفتح قسم القوائم.
    expect(app).toContain("link.startsWith('/products/')");
    expect(app).toContain("link.startsWith('/saved-lists')");
    expect(app).toContain("setView('savedLists')");
  });
});
