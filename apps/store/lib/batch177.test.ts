import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 177: تقييم السائق بعد التسليم. */
describe('driver rating UI (batch 177)', () => {
  it('نموذج التقييم ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain(
      'customer/orders/${order.id}/driver-rating');
    expect(src).toContain('DriverRatingPanel');
    expect(src).toContain('clear_communication');
    expect(DICTIONARY['store.driverRating.title'].ar)
      .toContain('تقييم السائق');
    expect(DICTIONARY['store.driverRating.title'].en)
      .toContain('Rate the driver');
    expect(DICTIONARY['store.driverRating.note'].en)
      .toContain('no automatic pay');
  });
});
