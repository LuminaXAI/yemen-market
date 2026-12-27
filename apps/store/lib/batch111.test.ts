import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 111: حذف كل العناوين المحفوظة في واجهة المتجر. */
describe('addresses delete all UI (batch 111)', () => {
  it('زر حذف الكل وتأكيده ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain("act('customer/addresses','DELETE'");
    expect(src).toContain('store.addresses.deleteAll');
    expect(src).toContain('store.addresses.deleteAllConfirm');
    expect(src).toContain('store.addresses.deleteAllNote');
    expect(DICTIONARY['store.addresses.deleteAll'].ar)
      .toContain('حذف كل عناويني المحفوظة');
    expect(DICTIONARY['store.addresses.deleteAll'].en)
      .toBe('Delete all my saved addresses');
    expect(DICTIONARY['store.addresses.deleteAllNote'].en)
      .toContain('cannot be undone');
  });
});
