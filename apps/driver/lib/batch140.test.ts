import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 140: حذف إشعار واحد ظاهر. */
describe('driver delete one notification UI (batch 140)', () => {
  it('زر حذف الإشعار ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain('notifications/${n.id}');
    expect(src).toContain('driver.notifications.deleteOne');
    expect(DICTIONARY['driver.notifications.deleteOne'].ar).toContain('حذف الإشعار');
    expect(DICTIONARY['driver.notifications.deleteOne'].en).toContain('Delete notification');
    expect(DICTIONARY['driver.notifications.deleteOneNote'].en).toContain('held ones cannot be deleted');
  });
});
