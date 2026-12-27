import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 115: نسخ السلة إلى المفضلة في واجهة المتجر. */
describe('cart copy to favorites UI (batch 115)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/cart/copy-to-favorites');
    expect(src).toContain('store.app.cartCopyAllToFavorites');
    expect(src).toContain('store.app.cartCopyAllToFavoritesNote');
    expect(DICTIONARY['store.app.cartCopyAllToFavorites'].ar)
      .toContain('المفضلة');
    expect(DICTIONARY['store.app.cartCopyAllToFavorites'].en)
      .toContain('favorites');
    expect(DICTIONARY['store.app.cartCopyAllToFavoritesNote'].en)
      .toContain('200');
  });
});
