import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 133: حذف كل ردود البائع على المراجعات المنشورة. */
describe('seller delete all review replies UI (batch 133)', () => {
  it('زر الحذف الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('seller/reviews/replies'");
    expect(src).toContain('seller.afterSales.deleteAllReviewReplies');
    expect(DICTIONARY['seller.afterSales.deleteAllReviewReplies'].ar).toContain('كل ردودي');
    expect(DICTIONARY['seller.afterSales.deleteAllReviewReplies'].en).toContain('all my replies');
    expect(DICTIONARY['seller.afterSales.deleteAllReviewRepliesNote'].en).toContain('admin-hidden reviews stay');
  });
});
