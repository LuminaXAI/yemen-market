import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 105: إلغاء أرشفة كل الإشعارات في واجهة store. */
describe('notifications unarchive all UI (batch 105)', () => {
  it('زر إلغاء أرشفة الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/unarchive-all'");
    expect(src).toContain('store.notifications.unarchiveAll');
    expect(src).toContain('store.notifications.unarchiveAllNote');
    expect(DICTIONARY['store.notifications.unarchiveAll'].ar)
      .toContain('إلغاء أرشفة الكل');
    expect(DICTIONARY['store.notifications.unarchiveAll'].en)
      .toBe('Unarchive all');
    expect(DICTIONARY['store.notifications.unarchiveAllNote'].en)
      .toContain('no SMS');
  });
});
