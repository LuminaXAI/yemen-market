import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 126: تفعيل كل كوبونات الإدارة في واجهة الإدارة. */
describe('admin coupons activate all UI (batch 126)', () => {
  it('زر التفعيل الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/promotions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/coupons/activate-all');
    expect(src).toContain('admin.promotions.activateAllAdmin');
    expect(src).toContain(
      'admin.promotions.activateAllAdminNote');
    expect(DICTIONARY['admin.promotions.activateAllAdmin'].ar)
      .toContain('المنصة');
    expect(DICTIONARY['admin.promotions.activateAllAdmin'].en)
      .toContain('platform');
    expect(
      DICTIONARY['admin.promotions.activateAllAdminNote'].en)
      .toContain('not extended');
  });
});
