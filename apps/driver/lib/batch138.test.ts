import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 138: حذف الإشعارات المؤرشفة (driver). */
describe('driver delete archived notifications UI (batch 138)', () => {
  it('زر الحذف ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('notifications/archived'");
    const bff = readFileSync(new URL('../app/api/[...path]/route.ts', import.meta.url), 'utf8');
    expect(bff).toContain("path === 'notifications/archived'");
    expect(bff).toContain('export const DELETE = handle;');
    expect(src).toContain('driver.notifications.deleteArchived');
    expect(DICTIONARY['driver.notifications.deleteArchived'].ar).toContain('حذف المؤرشفة');
    expect(DICTIONARY['driver.notifications.deleteArchived'].en).toContain('Delete all archived');
    expect(DICTIONARY['driver.notifications.deleteArchivedNote'].en).toContain('held ones are untouched');
  });
});
