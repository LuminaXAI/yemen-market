import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 124: نسخ السلة إلى المقارنة في واجهة المتجر. */
describe('cart copy to compare UI (batch 124)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/cart/copy-to-compare');
    expect(src).toContain('store.app.cartCopyAllToCompare');
    expect(src).toContain(
      'store.app.cartCopyAllToCompareNote');
    expect(DICTIONARY['store.app.cartCopyAllToCompare'].ar)
      .toContain('المقارنة');
    expect(DICTIONARY['store.app.cartCopyAllToCompare'].en)
      .toContain('comparison');
    expect(
      DICTIONARY['store.app.cartCopyAllToCompareNote'].en)
      .toContain('4');
  });
});
