import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 144: نسخ عنوان عميل باسم جديد. */
describe('customer address duplicate UI (batch 144)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/addresses/${a.id}/duplicate');
    expect(src).toContain('store.addresses.duplicate');
    expect(DICTIONARY['store.addresses.duplicate'].ar).toContain('نسخ العنوان');
    expect(DICTIONARY['store.addresses.duplicate'].en).toContain('Duplicate address');
    expect(DICTIONARY['store.addresses.duplicateNote'].en).toContain('non-default');
  });
});
