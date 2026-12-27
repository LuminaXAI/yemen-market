import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 113: حذف كل الأسئلة المعلقة في واجهة المتجر. */
describe('pending questions delete all UI (batch 113)', () => {
  it('زر حذف الكل ومساره وتأكيده ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/my-questions.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/api/customer/product-questions/pending');
    expect(src).toContain('store.questions.deleteAllPending');
    expect(src).toContain('store.questions.deleteAllPendingConfirm');
    expect(DICTIONARY['store.questions.deleteAllPending'].ar)
      .toContain('المعلقة');
    expect(DICTIONARY['store.questions.deleteAllPending'].en)
      .toContain('pending');
    expect(DICTIONARY['store.questions.deleteAllPendingConfirm'].en)
      .toContain('cannot be undone');
  });
});
