import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 88: حذف رد البائع في واجهة الإدارة. */
describe('seller review reply delete admin UI (batch 88)', () => {
  it('نص حذف الرد باللغتين', () => {
    const src = readFileSync(
      new URL('../app/after-sales.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin.after-sales.sellerReplyNote');
    expect(DICTIONARY['admin.after-sales.sellerReplyNote'].ar)
      .toContain('حذف البائع لرده');
    expect(DICTIONARY['admin.after-sales.sellerReplyNote'].en)
      .toContain('deleting their reply');
  });
});
