import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 123: تعطيل كل عروض المنصة في واجهة الإدارة. */
describe('admin coupons deactivate all UI (batch 123)', () => {
  it('زر التعطيل الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/promotions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/coupons/deactivate-all');
    expect(src).toContain('admin.promotions.deactivateAllAdmin');
    expect(src).toContain(
      'admin.promotions.deactivateAllAdminNote');
    expect(DICTIONARY['admin.promotions.deactivateAllAdmin'].ar)
      .toContain('المنصة');
    expect(DICTIONARY['admin.promotions.deactivateAllAdmin'].en)
      .toContain('platform');
    expect(
      DICTIONARY['admin.promotions.deactivateAllAdminNote'].en)
      .toContain('seller offers');
  });
});
