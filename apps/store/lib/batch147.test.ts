import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 147: نسخ بحث محفوظ معطَّلاً. */
describe('saved search duplicate UI (batch 147)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/saved-searches.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/saved-searches/${item.id}/duplicate');
    expect(src).toContain('store.savedSearches.duplicate');
    expect(DICTIONARY['store.savedSearches.duplicate'].ar).toContain('نسخ البحث معطَّلاً');
    expect(DICTIONARY['store.savedSearches.duplicate'].en).toContain('Duplicate search disabled');
    expect(DICTIONARY['store.savedSearches.duplicateNote'].en).toContain('always disabled');
  });
});
