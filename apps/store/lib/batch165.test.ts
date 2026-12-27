import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 165: طلب العميل مهلة انتظار قصيرة. */
describe('customer wait request UI (batch 165)', () => {
  it('نموذج الطلب ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/wait-request');
    expect(src).toContain('store.waitRequest.title');
    expect(src).toContain('WaitRequestPanel');
    expect(src).toContain('[5,10,15]');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.waitRequest.title');
    expect(driver).toContain('waitRequestMinutes');
    expect(DICTIONARY['store.waitRequest.title'].ar)
      .toContain('مهلة انتظار');
    expect(DICTIONARY['store.waitRequest.title'].en)
      .toContain('short wait');
    expect(DICTIONARY['store.waitRequest.note'].en)
      .toContain('not a promise');
  });
});
