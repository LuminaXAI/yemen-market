import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 86: عرض رد البائع في صفحة المنتج. */
describe('seller review reply store UI (batch 86)', () => {
  it('رد البائع ظاهر مع المراجعة باللغتين', () => {
    const src = readFileSync(
      new URL('../app/products/[id]/page.tsx', import.meta.url), 'utf8');
    expect(src).toContain('sellerReply');
    expect(src).toContain('store.product.sellerReply');
    expect(DICTIONARY['store.product.sellerReply'].ar).toBe('رد البائع');
    expect(DICTIONARY['store.product.sellerReply'].en)
      .toBe('Seller reply');
  });
});
