import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 129: استعادة كل مؤرشفات البائع في واجهة البائع. */
describe('seller restore all archived UI (batch 129)', () => {
  it('زر الاستعادة الجماعية ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/seller-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/products/restore-all');
    expect(src).toContain('seller.app.restoreAllArchived');
    expect(DICTIONARY['seller.app.restoreAllArchived'].ar).toContain('المؤرشفة');
    expect(DICTIONARY['seller.app.restoreAllArchived'].en).toContain('archived');
    expect(DICTIONARY['seller.app.restoreAllArchivedNote'].en).toContain('admin-suspended');
  });
});
