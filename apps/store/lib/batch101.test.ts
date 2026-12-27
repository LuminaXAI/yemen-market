import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 101: تفعيل/إيقاف كل البحوث المحفوظة في واجهة المتجر. */
describe('saved searches set all UI (batch 101)', () => {
  it('زرا تفعيل الكل وإيقافه ومسارهما باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-searches.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/saved-searches', {");
    expect(src).toContain('store.savedSearches.activateAll');
    expect(src).toContain('store.savedSearches.deactivateAll');
    expect(src).toContain('store.savedSearches.setAllNote');
    expect(DICTIONARY['store.savedSearches.activateAll'].ar)
      .toContain('تفعيل تنبيهات كل البحوث');
    expect(DICTIONARY['store.savedSearches.activateAll'].en)
      .toBe('Enable alerts for all searches');
    expect(DICTIONARY['store.savedSearches.deactivateAll'].en)
      .toBe('Pause alerts for all searches');
    expect(DICTIONARY['store.savedSearches.setAllNote'].en)
      .toContain('no retroactive effect');
  });
});
