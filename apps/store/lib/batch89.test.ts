import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 89: نسخ المفضلة إلى قائمة في واجهة المتجر. */
describe('favorites copy UI (batch 89)', () => {
  it('زر نسخ المفضلة ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/favorites/copy-to-saved-list');
    expect(src).toContain('store.savedLists.copyFavorites');
    expect(src).toContain('store.savedLists.copyFavoritesNote');
    expect(DICTIONARY['store.savedLists.copyFavorites'].ar)
      .toContain('نسخ مفضلتي كلها');
    expect(DICTIONARY['store.savedLists.copyFavorites'].en)
      .toBe('Copy all my favorites into this list');
    expect(DICTIONARY['store.savedLists.favoritesCopied'].en)
      .toContain('explicitly skipped');
  });
});
