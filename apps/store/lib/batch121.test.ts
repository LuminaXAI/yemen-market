import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 121: نسخ المفضلة إلى المقارنة في واجهة المتجر. */
describe('favorites copy to compare UI (batch 121)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/favorites/copy-to-compare');
    expect(src).toContain('store.app.favoritesCopyAllToCompare');
    expect(src).toContain(
      'store.app.favoritesCopyAllToCompareNote');
    expect(DICTIONARY['store.app.favoritesCopyAllToCompare'].ar)
      .toContain('المقارنة');
    expect(DICTIONARY['store.app.favoritesCopyAllToCompare'].en)
      .toContain('comparison');
    expect(
      DICTIONARY['store.app.favoritesCopyAllToCompareNote'].en)
      .toContain('4');
  });
});
