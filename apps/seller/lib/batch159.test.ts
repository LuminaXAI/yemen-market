import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 159: تأكيد تسليم البائع الطرود للسائق. */
describe('seller handover UI (batch 159)', () => {
  it('نموذج التسليم ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/handover');
    expect(src).toContain('seller.handover.title');
    expect(src).toContain('parcelCount');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('handover');
    expect(DICTIONARY['seller.handover.title'].ar)
      .toContain('تسليم الطرود');
    expect(DICTIONARY['seller.handover.title'].en)
      .toContain('Hand parcels');
    expect(DICTIONARY['seller.handover.help'].en)
      .toContain('custody record');
  });
});
