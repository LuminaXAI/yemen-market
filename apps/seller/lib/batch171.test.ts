import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 171: وزن الطرود وأبعاد أكبر طرد. */
describe('seller parcel dimensions UI (batch 171)', () => {
  it('نموذج الوزن والأبعاد ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/parcel-dimensions');
    expect(src).toContain('seller.parcelDims.title');
    expect(src).toContain("'weightGrams'");
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url), 'utf8');
    expect(driver).toContain('driver.parcelDims.title');
    expect(driver).toContain('parcelDimensions');
    expect(DICTIONARY['seller.parcelDims.title'].ar).toContain('وزن');
    expect(DICTIONARY['seller.parcelDims.title'].en)
      .toContain('dimensions');
    expect(DICTIONARY['seller.parcelDims.help'].en)
      .toContain('no weight fee');
  });
});
