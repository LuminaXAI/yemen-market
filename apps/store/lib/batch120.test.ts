import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 120: نسخ شاهدته مؤخراً إلى المفضلة في واجهة المتجر. */
describe('recently viewed copy to favorites UI (batch 120)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/recently-viewed.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/recently-viewed/copy-to-favorites');
    expect(src).toContain('store.recentlyViewed.copyAllToFavorites');
    expect(src).toContain(
      'store.recentlyViewed.copyAllToFavoritesNote');
    expect(DICTIONARY['store.recentlyViewed.copyAllToFavorites'].ar)
      .toContain('المفضلة');
    expect(DICTIONARY['store.recentlyViewed.copyAllToFavorites'].en)
      .toContain('favorites');
    expect(
      DICTIONARY['store.recentlyViewed.copyAllToFavoritesNote'].en)
      .toContain('200');
  });
});
