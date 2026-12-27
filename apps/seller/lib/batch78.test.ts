import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 78: تعديل/إلغاء إعلان مجدول في واجهة البائع. */
describe('scheduled announcement edit/cancel UI (batch 78)', () => {
  it('أزرار ومسارات التعديل والإلغاء للمجدول باللغتين', () => {
    const src = readFileSync(
      new URL('../app/announcements.tsx', import.meta.url), 'utf8');
    expect(src).toContain("method: 'PATCH'");
    expect(src).toContain('/cancel`');
    expect(src).toContain('expectedVersion: editing.version');
    expect(DICTIONARY['seller.announcements.editScheduled'].ar)
      .toContain('تعديل المجدول');
    expect(DICTIONARY['seller.announcements.cancelScheduled'].en)
      .toBe('Cancel scheduled');
    expect(DICTIONARY['seller.announcements.cancelledState'].en)
      .toContain('Cancelled before start');
  });
});
