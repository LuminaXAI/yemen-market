import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 151: نسخ قالب إشعار معطَّلاً. */
describe('admin notification template duplicate UI (batch 151)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/notification-center.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/notifications/templates/${t.id}/duplicate');
    expect(src).toContain('admin.notifications.duplicateTemplate');
    expect(DICTIONARY['admin.notifications.duplicateTemplate'].ar).toContain('نسخ القالب');
    expect(DICTIONARY['admin.notifications.duplicateTemplate'].en).toContain('Duplicate template');
    expect(DICTIONARY['admin.notifications.duplicateTemplateNote'].en).toContain('always-disabled');
  });
});
