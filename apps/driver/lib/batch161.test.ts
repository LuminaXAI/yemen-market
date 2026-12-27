import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 161: تأكيد استلام السائق الطرود بعددها. */
describe('driver parcel receipt UI (batch 161)', () => {
  it('نموذج التأكيد ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/driver-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('driver/shipments/${s.id}/parcel-receipt');
    expect(src).toContain('driver.parcelReceipt.title');
    expect(src).toContain('parcelMismatch');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('parcel-receipt');
    expect(DICTIONARY['driver.parcelReceipt.title'].ar)
      .toContain('استلام الطرود');
    expect(DICTIONARY['driver.parcelReceipt.title'].en)
      .toContain('parcel receipt');
    expect(DICTIONARY['driver.parcelReceipt.help'].en)
      .toContain('mismatch creates');
  });
});
