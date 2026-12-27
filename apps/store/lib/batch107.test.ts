import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 107: حذف كل القوائم غير الافتراضية في واجهة المتجر. */
describe('saved lists delete all UI (batch 107)', () => {
  it('زر حذف الكل وتأكيده ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/saved-lists', { method: 'DELETE' })");
    expect(src).toContain('store.savedLists.deleteAll');
    expect(src).toContain('store.savedLists.deleteAllConfirm');
    expect(src).toContain('store.savedLists.deleteAllNote');
    expect(DICTIONARY['store.savedLists.deleteAll'].ar)
      .toContain('حذف كل قائمي غير الافتراضية');
    expect(DICTIONARY['store.savedLists.deleteAll'].en)
      .toBe('Delete all my non-default lists');
    expect(DICTIONARY['store.savedLists.deleteAllNote'].en)
      .toContain('cannot be undone');
  });
});
