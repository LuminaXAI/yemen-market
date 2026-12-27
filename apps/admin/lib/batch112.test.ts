import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 112: تعليم كل الإشعارات غير مقروءة في واجهة admin. */
describe('notifications unread all UI (batch 112)', () => {
  it('زر تعليم الكل غير مقروء ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/unread-all'");
    expect(src).toContain('admin.notifications.unreadAll');
    expect(src).toContain('admin.notifications.unreadAllNote');
    expect(DICTIONARY['admin.notifications.unreadAll'].ar)
      .toContain('غير مقروء');
    expect(DICTIONARY['admin.notifications.unreadAll'].en)
      .toBe('Mark all as unread');
    expect(DICTIONARY['admin.notifications.unreadAllNote'].en)
      .toContain('no SMS');
  });
});
