import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 167: تعليمات مناولة طرود البائع. */
describe('seller handling instructions UI (batch 167)', () => {
  it('نموذج التعليمات ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/handling-instructions');
    expect(src).toContain('seller.handling.title');
    expect(src).toContain("'cold_chain'");
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.handling.title');
    expect(driver).toContain('handlingInstructions');
    expect(DICTIONARY['seller.handling.title'].ar)
      .toContain('مناولة');
    expect(DICTIONARY['seller.handling.title'].en)
      .toContain('handling');
    expect(DICTIONARY['seller.handling.help'].en)
      .toContain('no fee');
  });
});
