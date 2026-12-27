import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 106: أرشفة كل الإشعارات في واجهة seller. */
describe('notifications archive all UI (batch 106)', () => {
  it('زر أرشفة الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archive-all'");
    expect(src).toContain('seller.notifications.archiveAll');
    expect(src).toContain('seller.notifications.archiveAllNote');
    expect(DICTIONARY['seller.notifications.archiveAll'].ar)
      .toContain('أرشفة الكل');
    expect(DICTIONARY['seller.notifications.archiveAll'].en)
      .toBe('Archive all');
    expect(DICTIONARY['seller.notifications.archiveAllNote'].en)
      .toContain('no SMS');
  });
});
