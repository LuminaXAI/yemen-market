import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 86: رد البائع على مراجعة في واجهة البائع. */
describe('seller review reply UI (batch 86)', () => {
  it('نموذج ومسار رد المراجعة باللغتين', () => {
    const src = readFileSync(
      new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/reply');
    expect(src).toContain('seller.afterSales.replyToReview');
    expect(src).toContain('seller.afterSales.reviewReplyNote');
    expect(DICTIONARY['seller.afterSales.replyToReview'].ar)
      .toContain('رد على المراجعة');
    expect(DICTIONARY['seller.afterSales.replyToReview'].en)
      .toBe('Reply to review');
    expect(DICTIONARY['seller.afterSales.reviewReplySaved'].en)
      .toContain('notified in-app');
  });
});
