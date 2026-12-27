import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 106: أرشفة كل الإشعارات في واجهة store. */
describe('notifications archive all UI (batch 106)', () => {
  it('زر أرشفة الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archive-all'");
    expect(src).toContain('store.notifications.archiveAll');
    expect(src).toContain('store.notifications.archiveAllNote');
    expect(DICTIONARY['store.notifications.archiveAll'].ar)
      .toContain('أرشفة الكل');
    expect(DICTIONARY['store.notifications.archiveAll'].en)
      .toBe('Archive all');
    expect(DICTIONARY['store.notifications.archiveAllNote'].en)
      .toContain('no SMS');
  });
});
