import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 88: حذف رد البائع على مراجعة في واجهة البائع. */
describe('seller review reply delete UI (batch 88)', () => {
  it('زر حذف الرد ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain("method: 'DELETE'");
    expect(src).toContain('seller.afterSales.deleteReviewReply');
    expect(src).toContain('seller.afterSales.reviewReplyDeleteNote');
    expect(DICTIONARY['seller.afterSales.deleteReviewReply'].ar)
      .toContain('حذف ردك');
    expect(DICTIONARY['seller.afterSales.deleteReviewReply'].en)
      .toBe('Delete your review reply');
    expect(DICTIONARY['seller.afterSales.reviewReplyDeleted'].en)
      .toContain('notified in-app');
  });
});
