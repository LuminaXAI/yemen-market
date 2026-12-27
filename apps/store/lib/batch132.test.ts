import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 132: أرشفة الإشعارات غير المقروءة في واجهة store. */
describe('notifications archive unread UI (batch 132)', () => {
  it('زر أرشفة غير المقروء ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archive-unread'");
    expect(src).toContain('store.notifications.archiveUnread');
    expect(DICTIONARY['store.notifications.archiveUnread'].ar).toContain('غير المقروء');
    expect(DICTIONARY['store.notifications.archiveUnread'].en).toContain('unread');
    expect(DICTIONARY['store.notifications.archiveUnreadNote'].en).toContain('keeps read ones visible');
  });
});
