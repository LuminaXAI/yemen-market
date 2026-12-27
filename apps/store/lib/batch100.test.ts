import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 100: إضافة المقارنة كلها إلى السلة في واجهة المتجر. */
describe('compare add all to cart UI (batch 100)', () => {
  it('زر الإضافة ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/compare/add-to-cart'");
    expect(src).toContain('store.app.compareAddAllToCart');
    expect(src).toContain('store.app.compareAddAllToCartNote');
    expect(DICTIONARY['store.app.compareAddAllToCart'].ar)
      .toContain('إضافة المقارنة كلها إلى السلة');
    expect(DICTIONARY['store.app.compareAddAllToCart'].en)
      .toBe('Add whole comparison to cart');
    expect(DICTIONARY['store.app.compareAddAllToCartNote'].en)
      .toContain('no stock reserved');
  });
});
