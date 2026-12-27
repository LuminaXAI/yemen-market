import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 174: رمز ختم طرود البائع. */
describe('seller parcel seal UI (batch 174)', () => {
  it('نموذج الختم ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/parcel-seal');
    expect(src).toContain('seller.parcelSeal.title');
    expect(src).toContain('sealCode');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('parcel-seal');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.parcelSeal.title');
    expect(driver).toContain('parcelSeals');
    expect(DICTIONARY['seller.parcelSeal.title'].ar)
      .toContain('ختم');
    expect(DICTIONARY['seller.parcelSeal.title'].en)
      .toContain('seal');
    expect(DICTIONARY['seller.parcelSeal.help'].en)
      .toContain('no status or money change');
  });
});
