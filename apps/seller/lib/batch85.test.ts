import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 85: تمديد/تقصير نهاية إعلان نشط في واجهة البائع. */
describe('active announcement end adjust UI (batch 85)', () => {
  it('زر ومسار تعديل نهاية الإعلان النشط باللغتين', () => {
    const src = readFileSync(
      new URL('../app/announcements.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/active-end');
    expect(src).toContain('seller.announcements.adjustActiveEnd');
    expect(src).toContain('seller.announcements.activeEndNote');
    expect(DICTIONARY['seller.announcements.adjustActiveEnd'].ar)
      .toContain('نهاية الإعلان النشط');
    expect(DICTIONARY['seller.announcements.adjustActiveEnd'].en)
      .toBe('Extend/shorten active announcement end');
    expect(DICTIONARY['seller.announcements.activeEndSaved'].en)
      .toContain('without re-notifying followers');
  });
});
