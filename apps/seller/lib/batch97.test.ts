import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 97: تعيين مخزون مطلق جماعي في واجهة البائع. */
describe('bulk stock set UI (batch 97)', () => {
  it('قيمة مطلقة وسبب ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/inventory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/inventory/bulk-set');
    expect(src).toContain('seller.inventory.bulkStockSet');
    expect(src).toContain('seller.inventory.bulkStockSetNote');
    expect(DICTIONARY['seller.inventory.bulkStockSet'].ar)
      .toContain('تعيين مخزون مطلق للمحدد');
    expect(DICTIONARY['seller.inventory.bulkStockSet'].en)
      .toBe('Set absolute stock for selected');
    expect(DICTIONARY['seller.inventory.bulkStockSetNote'].en)
      .toContain('no partial change');
  });
});
