import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 117: تعليم كل محادثات الدعم مقروءة في الواجهة. */
describe('support read all UI (batch 117)', () => {
  it('زر قراءة الكل ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/support.tsx', import.meta.url), 'utf8');
    expect(src).toContain('admin/support/conversations/read-all');
    expect(src).toContain('admin.support.readAll');
    expect(src).toContain('admin.support.readAllNote');
    expect(DICTIONARY['admin.support.readAll'].ar).toContain('كل المحادثات');
    expect(DICTIONARY['admin.support.readAll'].en)
      .toContain('all conversations');
    expect(DICTIONARY['admin.support.readAllNote'].en).toContain('unread');
  });
});
