import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 146: نسخ إغلاق بائع منتهٍ مجدولاً. */
describe('seller closure duplicate UI (batch 146)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/store-settings.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/api/seller/store-closure/${closure.id}/duplicate');
    expect(src).toContain('seller.storeSettings.duplicate');
    expect(DICTIONARY['seller.storeSettings.duplicate'].ar).toContain('نسخ الإغلاق مجدولاً');
    expect(DICTIONARY['seller.storeSettings.duplicate'].en).toContain('Duplicate closure as scheduled');
    expect(DICTIONARY['seller.storeSettings.duplicateNote'].en).toContain('never closes immediately');
  });
});
