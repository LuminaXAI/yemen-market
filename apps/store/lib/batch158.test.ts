import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 158: تفضيل إعادة محاولة العميل بعد تعذر التسليم. */
describe('store delivery retry UI (batch 158)', () => {
  it('محرر التفضيل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain(
      'customer/orders/${order.id}/delivery-retry-preference');
    expect(src).toContain('store.deliveryRetry.title');
    expect(src).toContain('DeliveryRetryEditor');
    expect(src).toContain('contact_me_first');
    expect(DICTIONARY['store.deliveryRetry.title'].ar)
      .toContain('إعادة محاولة');
    expect(DICTIONARY['store.deliveryRetry.title'].en)
      .toContain('retry preference');
    expect(DICTIONARY['store.deliveryRetry.note'].en)
      .toContain('not a promise');
  });
});
