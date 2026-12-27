import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 143: نسخ إعلان بائع منتهٍ مجدولاً. */
describe('seller announcement duplicate UI (batch 143)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/announcements.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/announcements/${a.id}/duplicate');
    expect(src).toContain('seller.announcements.duplicate');
    expect(DICTIONARY['seller.announcements.duplicate'].ar).toContain('نسخ الإعلان مجدولاً');
    expect(DICTIONARY['seller.announcements.duplicate'].en).toContain('Duplicate as scheduled');
    expect(DICTIONARY['seller.announcements.duplicateNote'].en).toContain('before it starts');
  });
});
