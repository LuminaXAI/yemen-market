import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 109: نسخ شاهدته مؤخراً كله لقائمة في واجهة المتجر. */
describe('recently viewed copy to list UI (batch 109)', () => {
  it('زر النسخ ومساره ونصه باللغتين في المشاهدات والقوائم', () => {
    const viewed = readFileSync(
      new URL('../app/recently-viewed.tsx', import.meta.url), 'utf8');
    expect(viewed).toContain(
      "api('customer/recently-viewed/copy-to-saved-list'");
    expect(viewed).toContain('store.recentlyViewed.copyAllToList');
    expect(viewed).toContain('store.recentlyViewed.copyAllToListNote');
    const lists = readFileSync(
      new URL('../app/saved-lists.tsx', import.meta.url), 'utf8');
    expect(lists).toContain('store.savedLists.copyRecentlyViewed');
    expect(DICTIONARY['store.recentlyViewed.copyAllToList'].ar)
      .toContain('نسخ الكل إلى قائمة محفوظة');
    expect(DICTIONARY['store.recentlyViewed.copyAllToList'].en)
      .toBe('Copy all to a saved list');
    expect(DICTIONARY['store.recentlyViewed.copyAllToListNote'].en)
      .toContain('no stock is reserved');
    expect(DICTIONARY['store.savedLists.copyRecentlyViewed'].en)
      .toContain('recently viewed');
  });
});
