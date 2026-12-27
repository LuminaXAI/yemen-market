import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 154: تعديل ملاحظة توصيل الطلب قبل الإرسال. */
describe('store delivery note UI (batch 154)', () => {
  it('محرر الملاحظة ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/delivery-note');
    expect(src).toContain('store.deliveryNote.title');
    expect(src).toContain('DeliveryNoteEditor');
    expect(DICTIONARY['store.deliveryNote.title'].ar)
      .toContain('ملاحظة التوصيل');
    expect(DICTIONARY['store.deliveryNote.title'].en)
      .toContain('Delivery note');
    expect(DICTIONARY['store.deliveryNote.note'].en)
      .toContain('before dispatch');
  });
});
