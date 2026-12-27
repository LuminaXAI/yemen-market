import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 173: رسالة هدية العميل وإخفاء الأسعار. */
describe('customer gift message UI (batch 173)', () => {
  it('نموذج الهدية ومساره ونصه باللغتين وعرض البائع والسائق', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/gift-message');
    expect(src).toContain('store.gift.title');
    expect(src).toContain('GiftMessagePanel');
    expect(src).toContain('hidePrices');
    const seller = readFileSync(
      new URL('../../seller/app/invoices.tsx', import.meta.url),
      'utf8');
    expect(seller).toContain('seller.gift.title');
    expect(seller).toContain('giftMessage');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.gift.hidePrices');
    expect(driver).toContain('giftHidePrices');
    expect(DICTIONARY['store.gift.title'].ar).toContain('هدية');
    expect(DICTIONARY['store.gift.title'].en)
      .toContain('Gift message');
    expect(DICTIONARY['store.gift.note'].en)
      .toContain('no price change');
  });
});
