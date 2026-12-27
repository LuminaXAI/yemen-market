import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 176: قناة التواصل المفضلة للتوصيل. */
describe('contact channel UI (batch 176)', () => {
  it('نموذج القناة ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain(
      'customer/orders/${order.id}/contact-channel');
    expect(src).toContain('ContactChannelPanel');
    expect(src).toContain('in_app_only');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.contactChannel.title');
    expect(driver).toContain('contactChannelPreference');
    expect(DICTIONARY['store.contactChannel.title'].ar)
      .toContain('قناة التواصل');
    expect(DICTIONARY['store.contactChannel.title'].en)
      .toContain('contact channel');
    expect(DICTIONARY['store.contactChannel.note'].en)
      .toContain('no real SMS');
  });
});
