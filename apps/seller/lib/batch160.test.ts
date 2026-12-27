import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 160: إشارة جاهزية البائع للاستلام. */
describe('seller ready UI (batch 160)', () => {
  it('زر الجاهزية ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/invoices.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/suborders/${s.id}/ready-for-pickup');
    expect(src).toContain('seller.ready.title');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('ready-for-pickup');
    expect(DICTIONARY['seller.ready.title'].ar).toContain('جاهز للاستلام');
    expect(DICTIONARY['seller.ready.title'].en).toContain('Ready for pickup');
    expect(DICTIONARY['seller.ready.help'].en)
      .toContain('not a driver assignment');
  });
});
