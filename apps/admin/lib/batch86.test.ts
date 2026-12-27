import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 86: عرض رد البائع في إدارة المراجعات. */
describe('seller review reply admin UI (batch 86)', () => {
  it('رد البائع ونص إخفائه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin.after-sales.sellerReply');
    expect(src).toContain('admin.after-sales.sellerReplyNote');
    expect(DICTIONARY['admin.after-sales.sellerReply'].ar)
      .toBe('رد البائع');
    expect(DICTIONARY['admin.after-sales.sellerReplyNote'].en)
      .toContain('hiding it hides the reply');
  });
});
