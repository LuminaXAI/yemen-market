import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 104: حذف كل البحوث المحفوظة في واجهة المتجر. */
describe('saved searches delete all UI (batch 104)', () => {
  it('زر حذف الكل وتأكيده ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-searches.tsx', import.meta.url), 'utf8');
    expect(src).toContain("method: 'DELETE'");
    expect(src).toContain('store.savedSearches.deleteAll');
    expect(src).toContain('store.savedSearches.deleteAllConfirm');
    expect(src).toContain('store.savedSearches.deleteAllNote');
    expect(DICTIONARY['store.savedSearches.deleteAll'].ar)
      .toContain('حذف كل بحوثي المحفوظة');
    expect(DICTIONARY['store.savedSearches.deleteAll'].en)
      .toBe('Delete all my saved searches');
    expect(DICTIONARY['store.savedSearches.deleteAllNote'].en)
      .toContain('cannot be undone');
  });
});
