import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 108: إضافة شاهدته مؤخراً كله للسلة في واجهة المتجر. */
describe('recently viewed add all to cart UI (batch 108)', () => {
  it('زر الإضافة ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/recently-viewed.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/recently-viewed/add-to-cart'");
    expect(src).toContain('store.recentlyViewed.addAllToCart');
    expect(src).toContain('store.recentlyViewed.addAllToCartNote');
    expect(DICTIONARY['store.recentlyViewed.addAllToCart'].ar)
      .toContain('إضافة الكل إلى السلة');
    expect(DICTIONARY['store.recentlyViewed.addAllToCart'].en)
      .toBe('Add all to cart');
    expect(DICTIONARY['store.recentlyViewed.addAllToCartNote'].en)
      .toContain('no stock reserved');
  });
});
