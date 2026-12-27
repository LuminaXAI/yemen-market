import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 119: نسخ المقارنة إلى المفضلة في واجهة المتجر. */
describe('compare copy to favorites UI (batch 119)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/compare/copy-to-favorites');
    expect(src).toContain('store.app.compareCopyAllToFavorites');
    expect(src).toContain('store.app.compareCopyAllToFavoritesNote');
    expect(DICTIONARY['store.app.compareCopyAllToFavorites'].ar)
      .toContain('المفضلة');
    expect(DICTIONARY['store.app.compareCopyAllToFavorites'].en)
      .toContain('favorites');
    expect(DICTIONARY['store.app.compareCopyAllToFavoritesNote'].en)
      .toContain('200');
  });
});
