import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 157: بلاغ نقص عنصر البائع قبل التعبئة. */
describe('seller shortage report UI (batch 157)', () => {
  it('نموذج البلاغ ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/shortage-report');
    expect(src).toContain('seller.shortage.title');
    expect(src).toContain('availableQuantity');
    expect(src).toContain('idempotencyKey');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('shortage-report');
    expect(DICTIONARY['seller.shortage.title'].ar)
      .toContain('نقص');
    expect(DICTIONARY['seller.shortage.title'].en)
      .toContain('shortage');
    expect(DICTIONARY['seller.shortage.help'].en)
      .toContain('ops task');
  });
});
