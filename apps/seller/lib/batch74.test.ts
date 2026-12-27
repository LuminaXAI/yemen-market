import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 74: جدولة إعلان متجر في واجهة البائع. */
describe('scheduled announcements (batch 74)', () => {
  it('قاموس مجدول كامل وحقل بدء مربوط', () => {
    for (const key of [
      'seller.announcements.scheduled',
      'seller.announcements.startsAt',
      'seller.announcements.starts',
    ]) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['seller.announcements.intro'].ar)
      .toContain('مجدول');
    const view = readFileSync(
      join(process.cwd(), 'app/announcements.tsx'), 'utf8');
    expect(view).toContain('startsAt');
    expect(view).toContain('datetime-local');
    expect(view).toContain("'scheduled'");
  });
});
