import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 164: إشارة جاهزية العميل للقاء. */
describe('customer ready UI (batch 164)', () => {
  it('زر الإشارة ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/customer-ready');
    expect(src).toContain('store.customerReady.title');
    expect(src).toContain('CustomerReadyPanel');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.customerReady.title');
    expect(driver).toContain('customerReadyAt');
    expect(DICTIONARY['store.customerReady.title'].ar)
      .toContain('جاهز للقاء');
    expect(DICTIONARY['store.customerReady.title'].en)
      .toContain('ready to meet');
    expect(DICTIONARY['store.customerReady.note'].en)
      .toContain('no status or fee change');
  });
});
