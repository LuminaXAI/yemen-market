import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 130: أرشفة كل منتجات البائع في واجهة البائع. */
describe('seller archive all products UI (batch 130)', () => {
  it('زر الأرشفة الجماعية ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/seller-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/products/archive-all');
    expect(src).toContain('seller.app.archiveAll');
    expect(DICTIONARY['seller.app.archiveAll'].ar).toContain('أرشفة');
    expect(DICTIONARY['seller.app.archiveAll'].en).toContain('Archive');
    expect(DICTIONARY['seller.app.archiveAllNote'].en).toContain('admin-suspended');
  });
});
