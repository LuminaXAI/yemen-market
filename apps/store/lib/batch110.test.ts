import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 110: إلغاء كل روابط مشاركة القوائم في واجهة المتجر. */
describe('share links revoke all UI (batch 110)', () => {
  it('زر إلغاء الكل وتأكيده ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(src).toContain(
      "api('customer/saved-lists/share-links/revoke-all'");
    expect(src).toContain('store.savedLists.revokeAllShareLinks');
    expect(src).toContain('store.savedLists.revokeAllShareLinksConfirm');
    expect(src).toContain('store.savedLists.revokeAllShareLinksNote');
    expect(DICTIONARY['store.savedLists.revokeAllShareLinks'].ar)
      .toContain('إلغاء كل روابط مشاركة قوائمي');
    expect(DICTIONARY['store.savedLists.revokeAllShareLinks'].en)
      .toBe('Revoke all my list share links');
    expect(DICTIONARY['store.savedLists.revokeAllShareLinksNote'].en)
      .toContain('cannot be undone');
  });
});
