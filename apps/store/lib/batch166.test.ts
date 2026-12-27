import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 166: تصحيح عنوان التوصيل قبل الاستلام. */
describe('customer address correction UI (batch 166)', () => {
  it('نموذج التصحيح ومساره ونصه باللغتين وعرض السائق', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/address-correction');
    expect(src).toContain('store.addressCorrection.title');
    expect(src).toContain('AddressCorrectionPanel');
    const driver = readFileSync(
      new URL('../../driver/app/driver-app.tsx', import.meta.url),
      'utf8');
    expect(driver).toContain('driver.addressCorrection.title');
    expect(driver).toContain('addressCorrectionUpdatedAt');
    expect(DICTIONARY['store.addressCorrection.title'].ar)
      .toContain('تصحيح عنوان');
    expect(DICTIONARY['store.addressCorrection.title'].en)
      .toContain('Correct delivery address');
    expect(DICTIONARY['store.addressCorrection.note'].en)
      .toContain('fee does not change');
  });
});
