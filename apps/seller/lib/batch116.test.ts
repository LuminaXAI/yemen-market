import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 116: تعطيل كل عروض البائع النشطة في واجهته. */
describe('seller coupons deactivate all UI (batch 116)', () => {
  it('زر التعطيل الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/promotions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/coupons/deactivate-all');
    expect(src).toContain('seller.promotions.deactivateAll');
    expect(src).toContain('seller.promotions.deactivateAllNote');
    expect(DICTIONARY['seller.promotions.deactivateAll'].ar)
      .toContain('كل عروضي');
    expect(DICTIONARY['seller.promotions.deactivateAll'].en)
      .toContain('all my active offers');
    expect(DICTIONARY['seller.promotions.deactivateAllNote'].en)
      .toContain('audited');
  });
});
