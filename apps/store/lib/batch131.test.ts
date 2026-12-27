import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 131: تعليم كل محادثات الدعم غير مقروءة في واجهة store. */
describe('support unread all UI (batch 131)', () => {
  it('زر غير مقروء الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/support.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/support/conversations/unread-all');
    expect(src).toContain('store.support.unreadAll');
    expect(DICTIONARY['store.support.unreadAll'].ar).toContain('غير مقروءة');
    expect(DICTIONARY['store.support.unreadAll'].en).toContain('unread');
    expect(DICTIONARY['store.support.unreadAllNote'].en).toContain('follow-up');
  });
});
