import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 139: حذف العميل كل مراجعاته. */
describe('store delete all my reviews UI (batch 139)', () => {
  it('زر الحذف الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/reviews'");
    expect(src).toContain('store.afterSales.deleteAllMyReviews');
    expect(DICTIONARY['store.afterSales.deleteAllMyReviews'].ar).toContain('حذف كل مراجعاتي');
    expect(DICTIONARY['store.afterSales.deleteAllMyReviews'].en).toContain('Delete all my reviews');
    expect(DICTIONARY['store.afterSales.deleteAllMyReviewsNote'].en).toContain('audit record without text');
  });
});
