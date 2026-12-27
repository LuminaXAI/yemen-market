import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 125: إخفاء كل منشورات البائع في واجهة البائع. */
describe('seller unpublish all UI (batch 125)', () => {
  it('زر الإخفاء الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/seller-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/products/unpublish-all');
    expect(src).toContain('seller.app.unpublishAll');
    expect(src).toContain('seller.app.unpublishAllNote');
    expect(DICTIONARY['seller.app.unpublishAll'].ar)
      .toContain('المنشورة');
    expect(DICTIONARY['seller.app.unpublishAll'].en)
      .toContain('published');
    expect(DICTIONARY['seller.app.unpublishAllNote'].en)
      .toContain('admin-suspended');
  });
});
