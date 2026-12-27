import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 87: دمج قائمة محفوظة في واجهة المتجر. */
describe('saved list merge UI (batch 87)', () => {
  it('اختيار هدف وزر دمج باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/merge');
    expect(src).toContain('store.savedLists.mergeList');
    expect(src).toContain('store.savedLists.mergeNote');
    expect(DICTIONARY['store.savedLists.mergeList'].ar)
      .toContain('دمج هذه القائمة');
    expect(DICTIONARY['store.savedLists.mergeList'].en)
      .toBe('Merge this list into another list');
    expect(DICTIONARY['store.savedLists.merged'].en)
      .toContain('merged into the target list');
  });
});
