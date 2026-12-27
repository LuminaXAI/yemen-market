import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 148: نسخ مهمة تشغيل مرئية مفتوحة. */
describe('admin ops task duplicate UI (batch 148)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/tasks.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/tasks/${selected.id}/duplicate');
    expect(src).toContain('admin.tasks.duplicate');
    expect(DICTIONARY['admin.tasks.duplicate'].ar).toContain('نسخ المهمة');
    expect(DICTIONARY['admin.tasks.duplicate'].en).toContain('Duplicate task');
    expect(DICTIONARY['admin.tasks.duplicateNote'].en).toContain('idempotency key');
  });
});
