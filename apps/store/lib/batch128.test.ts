import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 128: نسخ قائمة محفوظة إلى المقارنة في واجهة المتجر. */
describe('saved list copy to compare UI (batch 128)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/copy-to-compare');
    expect(src).toContain('store.savedLists.copyToCompare');
    expect(DICTIONARY['store.savedLists.copyToCompare'].ar).toContain('المقارنة');
    expect(DICTIONARY['store.savedLists.copyToCompare'].en).toContain('comparison');
    expect(DICTIONARY['store.savedLists.copyToCompareNote'].en).toContain('4');
  });
});
