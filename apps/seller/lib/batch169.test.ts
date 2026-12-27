import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 169: إشعار تأخير تجهيز البائع. */
describe('seller preparation delay UI (batch 169)', () => {
  it('نموذج التأخير ومساره ونصه باللغتين وعرض العميل والسائق', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/preparation-delay');
    expect(src).toContain('seller.prepDelay.title');
    expect(src).toContain("'power_outage'");
    const store = readFileSync(
      new URL('../../store/app/store-app.tsx', import.meta.url), 'utf8');
    expect(store).toContain('store.prepDelay.title');
    expect(store).toContain('preparationDelays');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url), 'utf8');
    expect(driver).toContain('driver.prepDelay.title');
    expect(DICTIONARY['seller.prepDelay.title'].ar).toContain('تأخير');
    expect(DICTIONARY['seller.prepDelay.title'].en).toContain('delay');
    expect(DICTIONARY['seller.prepDelay.help'].en)
      .toContain('not a time promise');
  });
});
