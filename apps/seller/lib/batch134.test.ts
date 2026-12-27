import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 134: حذف كل إجابات البائع على أسئلة المنتجات. */
describe('seller delete all answers UI (batch 134)', () => {
  it('زر الحذف الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/product-questions.tsx', import.meta.url), 'utf8');
    expect(src).toContain("fetch('/api/seller/product-questions/answers'");
    expect(src).toContain('seller.questions.deleteAllAnswers');
    expect(DICTIONARY['seller.questions.deleteAllAnswers'].ar).toContain('كل إجاباتي');
    expect(DICTIONARY['seller.questions.deleteAllAnswers'].en).toContain('all my answers');
    expect(DICTIONARY['seller.questions.deleteAllAnswersNote'].en).toContain('admin-hidden questions stay');
  });
});
