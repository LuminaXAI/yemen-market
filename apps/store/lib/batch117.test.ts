import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 117: تعليم كل محادثات الدعم مقروءة في الواجهة. */
describe('support read all UI (batch 117)', () => {
  it('زر قراءة الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/support.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/support/conversations/read-all');
    expect(src).toContain('store.support.readAll');
    expect(src).toContain('store.support.readAllNote');
    expect(DICTIONARY['store.support.readAll'].ar).toContain('كل المحادثات');
    expect(DICTIONARY['store.support.readAll'].en)
      .toContain('all conversations');
    expect(DICTIONARY['store.support.readAllNote'].en).toContain('unread');
  });
});
