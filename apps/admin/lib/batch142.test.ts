import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 142: نسخ الإدارة كوبون منصتها معطَّلاً. */
describe('admin coupon duplicate UI (batch 142)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/promotions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/coupons/${offer.code}/duplicate');
    expect(src).toContain('admin.promotions.duplicate');
    expect(DICTIONARY['admin.promotions.duplicate'].ar).toContain('نسخ كوبون المنصة');
    expect(DICTIONARY['admin.promotions.duplicate'].en).toContain('Duplicate platform coupon');
    expect(DICTIONARY['admin.promotions.duplicateNote'].en).toContain('always disabled');
  });
});
