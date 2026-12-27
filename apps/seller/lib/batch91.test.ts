import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 91: تعديل مخزون جماعي بدلتا في واجهة البائع. */
describe('bulk stock adjust UI (batch 91)', () => {
  it('اختيار متغيرات ودلتا وسبب ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/inventory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/inventory/bulk-adjust');
    expect(src).toContain('seller.inventory.bulkStockAdjust');
    expect(src).toContain('seller.inventory.bulkStockNote');
    expect(DICTIONARY['seller.inventory.bulkStockAdjust'].ar)
      .toContain('تعديل مخزون المتغيرات المحددة');
    expect(DICTIONARY['seller.inventory.bulkStockAdjust'].en)
      .toBe('Adjust selected variant stock by delta');
    expect(DICTIONARY['seller.inventory.bulkStockNote'].en)
      .toContain('no partial change');
  });
});
