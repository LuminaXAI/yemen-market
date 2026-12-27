import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 98: نسخ المقارنة كلها إلى قائمة في واجهة المتجر. */
describe('compare copy to saved list UI (batch 98)', () => {
  it('زر نسخ المقارنة ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/compare/copy-to-saved-list');
    expect(src).toContain('store.savedLists.copyCompare');
    expect(src).toContain('store.savedLists.copyCompareNote');
    expect(DICTIONARY['store.savedLists.copyCompare'].ar)
      .toContain('نسخ مقارنتي كلها');
    expect(DICTIONARY['store.savedLists.copyCompare'].en)
      .toBe('Copy my whole comparison into this list');
    expect(DICTIONARY['store.savedLists.copyCompareNote'].en)
      .toContain('your comparison is not touched');
  });
});
