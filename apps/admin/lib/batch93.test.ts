import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 93: عدّاد حذف إجابة البائع في واجهة الإدارة. */
describe('seller answer delete admin UI (batch 93)', () => {
  it('عدّاد الحذف باللغتين بلا نص محذوف', () => {
    const src = readFileSync(
      new URL('../app/product-questions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin.questions.answerDeletedCount');
    expect(DICTIONARY['admin.questions.answerDeletedCount'].ar)
      .toContain('حذف البائع إجابته');
    expect(DICTIONARY['admin.questions.answerDeletedCount'].en)
      .toContain('text in audit only');
  });
});
