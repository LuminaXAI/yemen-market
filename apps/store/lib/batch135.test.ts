import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 135: إلغاء كل تصويتات «مفيد» للعميل. */
describe('store remove all helpful votes UI (batch 135)', () => {
  it('زر الإلغاء الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/reviews/helpful-votes'");
    expect(src).toContain('store.afterSales.removeAllHelpfulVotes');
    expect(DICTIONARY['store.afterSales.removeAllHelpfulVotes'].ar).toContain('كل تصويتاتي');
    expect(DICTIONARY['store.afterSales.removeAllHelpfulVotes'].en).toContain('all my helpful votes');
    expect(DICTIONARY['store.afterSales.removeAllHelpfulVotesNote'].en).toContain('voter identities are never shown');
  });
});
