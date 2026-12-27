import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 103: إضافة المفضلة كلها إلى السلة في واجهة المتجر. */
describe('favorites add all to cart UI (batch 103)', () => {
  it('زر الإضافة ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/favorites/add-to-cart'");
    expect(src).toContain('store.app.favoritesAddAllToCart');
    expect(src).toContain('store.app.favoritesAddAllToCartNote');
    expect(DICTIONARY['store.app.favoritesAddAllToCart'].ar)
      .toContain('إضافة المفضلة كلها إلى السلة');
    expect(DICTIONARY['store.app.favoritesAddAllToCart'].en)
      .toBe('Add all favorites to cart');
    expect(DICTIONARY['store.app.favoritesAddAllToCartNote'].en)
      .toContain('no stock reserved');
  });
});
