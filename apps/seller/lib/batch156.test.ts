import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 156: تأكيد تعبئة فرعي البائع. */
describe('seller suborder packing UI (batch 156)', () => {
  it('نموذج التعبئة ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/pack');
    expect(src).toContain('seller.packing.title');
    expect(src).toContain('packedQuantity');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('pack');
    expect(DICTIONARY['seller.packing.title'].ar)
      .toContain('تعبئة');
    expect(DICTIONARY['seller.packing.title'].en)
      .toContain('packing');
    expect(DICTIONARY['seller.packing.help'].en)
      .toContain('exactly match');
  });
});
