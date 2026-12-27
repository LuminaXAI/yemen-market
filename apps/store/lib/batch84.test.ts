import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 84: نسخ قائمة محفوظة كاملة في واجهة المتجر. */
describe('saved list duplicate UI (batch 84)', () => {
  it('زر نسخ كامل ومسار duplicate بمفتاح عدم تكرار باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/duplicate');
    expect(src).toContain('idempotencyKey');
    expect(src).toContain('store.savedLists.duplicateList');
    expect(DICTIONARY['store.savedLists.duplicateList'].ar)
      .toContain('نسخ القائمة كاملة');
    expect(DICTIONARY['store.savedLists.duplicateList'].en)
      .toBe('Duplicate whole list');
    expect(DICTIONARY['store.savedLists.duplicateNote'].en)
      .toContain('never copies share links');
  });
});
