import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 149: نسخ قالب رد دعم معطَّلاً. */
describe('admin support template duplicate UI (batch 149)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/support.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/support/templates/${t.id}/duplicate');
    expect(src).toContain('admin.support.duplicate');
    expect(DICTIONARY['admin.support.duplicate'].ar).toContain('نسخ القالب');
    expect(DICTIONARY['admin.support.duplicate'].en).toContain('Duplicate template');
    expect(DICTIONARY['admin.support.duplicateNote'].en).toContain('always disabled');
  });
});
