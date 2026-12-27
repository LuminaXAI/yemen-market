import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 90: تعديل أسعار جماعي في واجهة البائع. */
describe('bulk price adjust UI (batch 90)', () => {
  it('نموذج النسبة والسبب ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/inventory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/products/bulk-price-adjust');
    expect(src).toContain('seller.inventory.bulkPriceAdjust');
    expect(src).toContain('seller.inventory.bulkPriceNote');
    expect(DICTIONARY['seller.inventory.bulkPriceAdjust'].ar)
      .toContain('تعديل أسعار المحدد');
    expect(DICTIONARY['seller.inventory.bulkPriceAdjust'].en)
      .toBe('Adjust selected prices by percent');
    expect(DICTIONARY['seller.inventory.bulkPriceNote'].en)
      .toContain('no partial change');
  });
});
