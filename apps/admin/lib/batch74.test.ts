import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 74: حالة مجدول في إشراف إعلانات الإدارة. */
describe('admin scheduled announcements (batch 74)', () => {
  it('قاموس وفلتر مجدول مربوطان', () => {
    const entry = DICTIONARY['admin.sellerAnnouncements.scheduled'];
    expect(entry.ar).toBe('مجدول');
    expect(entry.en).toBe('Scheduled');
    const view = readFileSync(
      join(process.cwd(), 'app/seller-announcements.tsx'), 'utf8');
    expect(view).toContain("'scheduled'");
  });
});
