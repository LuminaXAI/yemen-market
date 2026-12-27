import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 152: نسخ تصنيف مسودة. */
describe('admin category duplicate UI (batch 152)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/catalog-admin.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/catalog/categories/${c.id}/duplicate');
    expect(src).toContain('admin.catalog.duplicateCategory');
    expect(DICTIONARY['admin.catalog.duplicateCategory'].ar).toContain('نسخ التصنيف');
    expect(DICTIONARY['admin.catalog.duplicateCategory'].en).toContain('Duplicate category');
    expect(DICTIONARY['admin.catalog.duplicateCategoryNote'].en).toContain('always-draft');
  });
});
