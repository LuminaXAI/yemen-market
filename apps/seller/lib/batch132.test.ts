import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 132: أرشفة الإشعارات غير المقروءة في واجهة seller. */
describe('notifications archive unread UI (batch 132)', () => {
  it('زر أرشفة غير المقروء ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archive-unread'");
    expect(src).toContain('seller.notifications.archiveUnread');
    expect(DICTIONARY['seller.notifications.archiveUnread'].ar).toContain('غير المقروء');
    expect(DICTIONARY['seller.notifications.archiveUnread'].en).toContain('unread');
    expect(DICTIONARY['seller.notifications.archiveUnreadNote'].en).toContain('keeps read ones visible');
  });
});
