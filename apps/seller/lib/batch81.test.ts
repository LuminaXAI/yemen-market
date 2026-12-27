import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 81: تعديل إغلاق مجدول قبل بدئه في واجهة البائع. */
describe('scheduled closure edit UI (batch 81)', () => {
  it('زر ومسار التعديل للمجدول باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-settings.tsx', import.meta.url), 'utf8');
    expect(src).toContain("'PATCH'");
    expect(src).toContain('expectedVersion: current.version');
    expect(src).toContain('seller.storeSettings.editScheduled');
    expect(DICTIONARY['seller.storeSettings.editScheduled'].ar)
      .toContain('تعديل المجدول');
    expect(DICTIONARY['seller.storeSettings.editScheduled'].en)
      .toBe('Edit scheduled');
    expect(DICTIONARY['seller.storeSettings.editSaved'].en)
      .toContain('was edited');
  });
});
