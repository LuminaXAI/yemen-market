import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 122: نشر كل مسودات البائع في واجهة البائع. */
describe('seller publish all drafts UI (batch 122)', () => {
  it('زر النشر الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/seller-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/products/publish-all');
    expect(src).toContain('seller.app.publishAllDrafts');
    expect(src).toContain('seller.app.publishAllDraftsNote');
    expect(DICTIONARY['seller.app.publishAllDrafts'].ar)
      .toContain('مسوداتي');
    expect(DICTIONARY['seller.app.publishAllDrafts'].en)
      .toContain('drafts');
    expect(DICTIONARY['seller.app.publishAllDraftsNote'].en)
      .toContain('admin-suspended');
  });
});
