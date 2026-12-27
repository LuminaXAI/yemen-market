import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 64: إحصاءات روابط مشاركة مجملة وإشعار مالك عند النسخ. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store share-link aggregate stats (batch 64)', () => {
  it('نصوص الإحصاءات صريحة: مجملة بلا هوية وليست زواراً فريدين', () => {
    const note = DICTIONARY['store.savedLists.share.statsNote'];
    expect(note.ar).toContain('مجملة فقط');
    expect(note.ar).toContain('ليست زواراً فريدين');
    expect(note.ar).toContain('بلا اسم أو هاتف أو هوية');
    expect(note.ar).toContain('24 ساعة');
    expect(note.en).toContain('aggregate only');
    expect(note.en).toContain('not unique visitors');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
    for (const key of [
      'store.savedLists.share.statsTotal',
      'store.savedLists.share.linkStats',
      'store.savedLists.share.lastPreviewedAt',
      'store.savedLists.share.lastCopiedAt',
    ] as const) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('قسم الروابط يعرض إجمالي القائمة وعدّادات كل رابط وآخر فتح/نسخ', () => {
    const section = read('app/saved-lists.tsx');
    expect(section).toContain("tt('store.savedLists.share.statsNote')");
    expect(section).toContain('stats.totalPreviews');
    expect(section).toContain('stats.totalCopies');
    expect(section).toContain('link.previewCount');
    expect(section).toContain('link.copyCount');
    expect(section).toContain('link.lastPreviewedAt');
    expect(section).toContain('link.lastCopiedAt');
    const logic = read('lib/logic.ts');
    expect(logic).toContain('SavedListShareStats');
    expect(logic).toContain('previewCount:number');
  });
});
