import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 117: تعليم كل محادثات الدعم مقروءة في الواجهة. */
describe('support read all UI (batch 117)', () => {
  it('زر قراءة الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/support.tsx', import.meta.url), 'utf8');
    expect(src).toContain('seller/support/conversations/read-all');
    expect(src).toContain('seller.support.readAll');
    expect(src).toContain('seller.support.readAllNote');
    expect(DICTIONARY['seller.support.readAll'].ar).toContain('كل المحادثات');
    expect(DICTIONARY['seller.support.readAll'].en)
      .toContain('all conversations');
    expect(DICTIONARY['seller.support.readAllNote'].en).toContain('unread');
  });
});
