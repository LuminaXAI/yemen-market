import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 66: تصدير قائمة محفوظة CSV/طباعة في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store saved-list export (batch 66)', () => {
  it('نصوص التصدير صريحة عربي/إنجليزي بلا حجز أو طلب', () => {
    const note = DICTIONARY['store.savedLists.exportNote'];
    expect(note.ar).toContain('لا حجز مخزون ولا طلب ولا دفع');
    expect(note.en).toContain('no stock reserved');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
    for (const key of [
      'store.savedLists.exportCsv', 'store.savedLists.exportPrint',
    ] as const) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('زرا CSV وطباعة عبر BFF بلغة الواجهة الحالية', () => {
    const section = read('app/saved-lists.tsx');
    expect(section).toContain('/export?format=csv');
    expect(section).toContain('/export?format=print');
    expect(section).toContain('getCurrentLanguage()');
    expect(section).toContain("tt('store.savedLists.exportNote')");
  });
});
