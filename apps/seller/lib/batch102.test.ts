import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 102: تعيين حد تنبيه جماعي في واجهة البائع. */
describe('bulk threshold set UI (batch 102)', () => {
  it('قيمة حد وسبب ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/inventory.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/inventory/bulk-threshold');
    expect(src).toContain('seller.inventory.bulkThresholdSet');
    expect(src).toContain('seller.inventory.bulkThresholdNote');
    expect(DICTIONARY['seller.inventory.bulkThresholdSet'].ar)
      .toContain('تعيين حد تنبيه للمحدد');
    expect(DICTIONARY['seller.inventory.bulkThresholdSet'].en)
      .toBe('Set alert threshold for selected');
    expect(DICTIONARY['seller.inventory.bulkThresholdNote'].en)
      .toContain('no partial change');
  });
});
