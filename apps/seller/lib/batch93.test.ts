import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 93: حذف إجابة البائع في واجهته. */
describe('seller answer delete UI (batch 93)', () => {
  it('زر حذف الإجابة بتأكيد ومساره باللغتين', () => {
    const src = readFileSync(
      new URL('../app/product-questions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller.questions.deleteAnswer');
    expect(src).toContain("method: 'DELETE'");
    expect(DICTIONARY['seller.questions.deleteAnswer'].ar)
      .toContain('حذف إجابتي');
    expect(DICTIONARY['seller.questions.deleteAnswer'].en)
      .toBe('Delete my answer');
    expect(DICTIONARY['seller.questions.deleteAnswerConfirm'].en)
      .toContain('only in audit');
  });
});
