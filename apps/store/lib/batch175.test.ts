import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 175: تفضيل الاستبدال عند نفاد عنصر. */
describe('substitution preference UI (batch 175)', () => {
  it('نموذج التفضيل ومساره ونصه باللغتين وعرض البائع', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain(
      'customer/orders/${order.id}/substitution-preference');
    expect(src).toContain('SubstitutionPreferencePanel');
    expect(src).toContain('replace_similar');
    const seller = readFileSync(
      new URL('../../seller/app/invoices.tsx', import.meta.url),
      'utf8');
    expect(seller).toContain('seller.substitution.title');
    expect(seller).toContain('substitutionPreference');
    expect(DICTIONARY['store.substitution.title'].ar)
      .toContain('نفد');
    expect(DICTIONARY['store.substitution.title'].en)
      .toContain('unavailable');
    expect(DICTIONARY['store.substitution.note'].en)
      .toContain('no automatic');
  });
});
