import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 145: نسخ محتوى إدارة غير سياسة مسودة. */
describe('admin content duplicate UI (batch 145)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/content-admin.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/content/${item.id}/duplicate');
    expect(src).toContain('admin.content.duplicate');
    expect(DICTIONARY['admin.content.duplicate'].ar).toContain('نسخ المحتوى مسودة');
    expect(DICTIONARY['admin.content.duplicate'].en).toContain('Duplicate content as draft');
    expect(DICTIONARY['admin.content.duplicateNote'].en).toContain('always as a draft');
  });
});
