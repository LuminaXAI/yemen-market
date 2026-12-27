import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 138: حذف الإشعارات المؤرشفة (admin). */
describe('admin delete archived notifications UI (batch 138)', () => {
  it('زر الحذف ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archived'");
    expect(src).toContain('admin.notifications.deleteArchived');
    expect(DICTIONARY['admin.notifications.deleteArchived'].ar).toContain('حذف المؤرشفة');
    expect(DICTIONARY['admin.notifications.deleteArchived'].en).toContain('Delete all archived');
    expect(DICTIONARY['admin.notifications.deleteArchivedNote'].en).toContain('held ones are untouched');
  });
});
