import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 118: تفعيل كل عروض البائع المعطَّلة في واجهته. */
describe('seller coupons activate all UI (batch 118)', () => {
  it('زر التفعيل الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/promotions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/coupons/activate-all');
    expect(src).toContain('seller.promotions.activateAll');
    expect(src).toContain('seller.promotions.activateAllNote');
    expect(DICTIONARY['seller.promotions.activateAll'].ar)
      .toContain('كل عروضي');
    expect(DICTIONARY['seller.promotions.activateAll'].en)
      .toContain('all my disabled offers');
    expect(DICTIONARY['seller.promotions.activateAllNote'].en)
      .toContain('audited');
  });
});
