import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 94: إلغاء متابعة كل المتاجر في واجهة المتجر. */
describe('store follows clear UI (batch 94)', () => {
  it('زر إلغاء الكل بتأكيد ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-follows.tsx', import.meta.url), 'utf8');
    expect(src).toContain(
      "api('customer/store-follows', { method: 'DELETE' })");
    expect(src).toContain('store.storeFollows.clearAll');
    expect(src).toContain('store.storeFollows.clearAllConfirm');
    expect(DICTIONARY['store.storeFollows.clearAll'].ar)
      .toContain('إلغاء متابعة كل المتاجر');
    expect(DICTIONARY['store.storeFollows.clearAll'].en)
      .toBe('Unfollow all stores');
    expect(DICTIONARY['store.storeFollows.clearAllConfirm'].en)
      .toContain('will not be touched');
  });
});
