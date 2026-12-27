import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 168: إعلان حالة استلام الطلب. */
describe('customer receipt condition UI (batch 168)', () => {
  it('نموذج الحالة ومساره ونصه باللغتين وعرض الإدارة', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/receipt-condition');
    expect(src).toContain('store.receiptCondition.title');
    expect(src).toContain('ReceiptConditionPanel');
    expect(src).toContain("'missing_items'");
    const admin = readFileSync(
      new URL('../../admin/app/page.tsx', import.meta.url),
      'utf8');
    expect(admin).toContain('admin.receiptCondition.title');
    expect(admin).toContain('receiptCondition');
    expect(DICTIONARY['store.receiptCondition.title'].ar)
      .toContain('حالة استلام');
    expect(DICTIONARY['store.receiptCondition.title'].en)
      .toContain('receipt condition');
    expect(DICTIONARY['store.receiptCondition.note'].en)
      .toContain('no automatic dispute');
  });
});
