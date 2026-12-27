import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 170: إعلان نقد التسليم والباقي. */
describe('customer COD change UI (batch 170)', () => {
  it('نموذج النقد ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/cod-change-request');
    expect(src).toContain('store.codChange.title');
    expect(src).toContain('CodChangePanel');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url), 'utf8');
    expect(driver).toContain('driver.codChange.title');
    expect(driver).toContain('codChangeYer');
    expect(DICTIONARY['store.codChange.title'].ar).toContain('الباقي');
    expect(DICTIONARY['store.codChange.title'].en).toContain('change');
    expect(DICTIONARY['store.codChange.note'].en)
      .toContain('no collection now');
  });
});
