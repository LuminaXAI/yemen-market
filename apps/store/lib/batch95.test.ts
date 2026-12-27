import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 95: نسخ السلة كلها إلى قائمة في واجهة المتجر. */
describe('cart copy to saved list UI (batch 95)', () => {
  it('زر نسخ السلة ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/cart/copy-to-saved-list');
    expect(src).toContain('store.savedLists.copyCart');
    expect(src).toContain('store.savedLists.copyCartNote');
    expect(DICTIONARY['store.savedLists.copyCart'].ar)
      .toContain('نسخ سلتي كلها');
    expect(DICTIONARY['store.savedLists.copyCart'].en)
      .toBe('Copy my whole cart into this list');
    expect(DICTIONARY['store.savedLists.copyCartNote'].en)
      .toContain('your cart is not touched');
  });
});
