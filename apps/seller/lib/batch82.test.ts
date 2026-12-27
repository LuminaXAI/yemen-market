import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 82: تمديد/تقصير نهاية إغلاق نشط في واجهة البائع. */
describe('active closure end adjust UI (batch 82)', () => {
  it('زر ومسار تعديل نهاية النشط باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-settings.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/active-end');
    expect(src).toContain('seller.storeSettings.adjustActiveEnd');
    expect(src).toContain('seller.storeSettings.activeEndNote');
    expect(DICTIONARY['seller.storeSettings.adjustActiveEnd'].ar)
      .toContain('نهاية الإغلاق النشط');
    expect(DICTIONARY['seller.storeSettings.adjustActiveEnd'].en)
      .toBe('Extend/shorten active closure end');
    expect(DICTIONARY['seller.storeSettings.activeEndSaved'].en)
      .toContain('was adjusted');
  });
});
