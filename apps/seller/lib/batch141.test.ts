import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 141: نسخ البائع كوبونه معطَّلاً. */
describe('seller coupon duplicate UI (batch 141)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/promotions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/coupons/${offer.code}/duplicate');
    expect(src).toContain('seller.promotions.duplicate');
    expect(DICTIONARY['seller.promotions.duplicate'].ar).toContain('نسخ الكوبون');
    expect(DICTIONARY['seller.promotions.duplicate'].en).toContain('Duplicate coupon');
    expect(DICTIONARY['seller.promotions.duplicateNote'].en).toContain('always disabled');
  });
});
