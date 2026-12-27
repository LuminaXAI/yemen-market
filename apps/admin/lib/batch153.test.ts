import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 153: نسخ منطقة توصيل معطَّلة. */
describe('admin delivery zone duplicate UI (batch 153)', () => {
  it('زر النسخ ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/delivery-fees.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/delivery-zones/${z.id}/duplicate');
    expect(src).toContain('admin.delivery-fees.duplicateZone');
    expect(DICTIONARY['admin.delivery-fees.duplicateZone'].ar).toContain('نسخ المنطقة');
    expect(DICTIONARY['admin.delivery-fees.duplicateZone'].en).toContain('Duplicate zone');
    expect(DICTIONARY['admin.delivery-fees.duplicateZoneNote'].en).toContain('always-disabled');
  });
});
