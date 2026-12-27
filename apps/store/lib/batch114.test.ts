import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 114: نسخ قائمة إلى المفضلة في واجهة المتجر. */
describe('saved list copy to favorites UI (batch 114)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/copy-to-favorites');
    expect(src).toContain('store.savedLists.copyToFavorites');
    expect(src).toContain('store.savedLists.copyToFavoritesNote');
    expect(DICTIONARY['store.savedLists.copyToFavorites'].ar)
      .toContain('المفضلة');
    expect(DICTIONARY['store.savedLists.copyToFavorites'].en)
      .toContain('favorites');
    expect(DICTIONARY['store.savedLists.copyToFavoritesNote'].en)
      .toContain('200');
  });
});
