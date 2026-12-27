import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 127: نسخ شاهدته مؤخراً إلى المقارنة في واجهة المتجر. */
describe('recently viewed copy to compare UI (batch 127)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/recently-viewed.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/recently-viewed/copy-to-compare');
    expect(src).toContain('store.recentlyViewed.copyAllToCompare');
    expect(DICTIONARY['store.recentlyViewed.copyAllToCompare'].ar).toContain('المقارنة');
    expect(DICTIONARY['store.recentlyViewed.copyAllToCompare'].en).toContain('comparison');
    expect(DICTIONARY['store.recentlyViewed.copyAllToCompareNote'].en).toContain('4');
  });
});
