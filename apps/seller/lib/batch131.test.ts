import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 131: تعليم كل محادثات الدعم غير مقروءة في واجهة seller. */
describe('support unread all UI (batch 131)', () => {
  it('زر غير مقروء الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/support.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/support/conversations/unread-all');
    expect(src).toContain('seller.support.unreadAll');
    expect(DICTIONARY['seller.support.unreadAll'].ar).toContain('غير مقروءة');
    expect(DICTIONARY['seller.support.unreadAll'].en).toContain('unread');
    expect(DICTIONARY['seller.support.unreadAllNote'].en).toContain('follow-up');
  });
});
