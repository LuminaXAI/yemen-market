import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 138: حذف الإشعارات المؤرشفة (store). */
describe('store delete archived notifications UI (batch 138)', () => {
  it('زر الحذف ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archived'");
    expect(src).toContain('store.notifications.deleteArchived');
    expect(DICTIONARY['store.notifications.deleteArchived'].ar).toContain('حذف المؤرشفة');
    expect(DICTIONARY['store.notifications.deleteArchived'].en).toContain('Delete all archived');
    expect(DICTIONARY['store.notifications.deleteArchivedNote'].en).toContain('held ones are untouched');
  });
});
