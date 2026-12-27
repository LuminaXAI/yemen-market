import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 92: مسح المفضلة كلها في واجهة المتجر. */
describe('favorites clear UI (batch 92)', () => {
  it('زر مسح المفضلة بتأكيد ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/favorites',{method:'DELETE'})");
    expect(src).toContain('store.app.clearFavorites');
    expect(src).toContain('store.app.clearFavoritesConfirm');
    expect(DICTIONARY['store.app.clearFavorites'].ar)
      .toContain('مسح مفضلتي كلها');
    expect(DICTIONARY['store.app.clearFavorites'].en)
      .toBe('Clear all my favorites');
    expect(DICTIONARY['store.app.clearFavoritesConfirm'].en)
      .toContain('will not be touched');
  });
});
