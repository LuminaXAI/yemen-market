import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 136: حذف العميل لمراجعته. */
describe('store delete my review UI (batch 136)', () => {
  it('زر الحذف ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/reviews/${mine.id}');
    expect(src).toContain('store.afterSales.deleteMyReview');
    expect(DICTIONARY['store.afterSales.deleteMyReview'].ar).toContain('حذف مراجعتي');
    expect(DICTIONARY['store.afterSales.deleteMyReview'].en).toContain('Delete my review');
    expect(DICTIONARY['store.afterSales.deleteMyReviewNote'].en).toContain('audit record without text');
  });
});
