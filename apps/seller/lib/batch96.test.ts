import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 96: تعيين أسعار مطلق جماعي في واجهة البائع. */
describe('bulk price set UI (batch 96)', () => {
  it('سعر مطلق وسبب ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/inventory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/products/bulk-price-set');
    expect(src).toContain('seller.inventory.bulkPriceSet');
    expect(src).toContain('seller.inventory.bulkPriceSetNote');
    expect(DICTIONARY['seller.inventory.bulkPriceSet'].ar)
      .toContain('تعيين سعر مطلق للمحدد');
    expect(DICTIONARY['seller.inventory.bulkPriceSet'].en)
      .toBe('Set absolute price for selected');
    expect(DICTIONARY['seller.inventory.bulkPriceSetNote'].en)
      .toContain('no partial change');
  });
});
