import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 150: نسخ قاعدة رسم توصيل معطَّلة. */
describe('admin delivery fee rule duplicate UI (batch 150)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/delivery-fees.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/delivery-fee-rules/${r.id}/duplicate');
    expect(src).toContain('admin.delivery-fees.duplicate');
    expect(DICTIONARY['admin.delivery-fees.duplicate'].ar).toContain('نسخ القاعدة');
    expect(DICTIONARY['admin.delivery-fees.duplicate'].en).toContain('Duplicate rule');
    expect(DICTIONARY['admin.delivery-fees.duplicateNote'].en).toContain('always-disabled');
  });
});
