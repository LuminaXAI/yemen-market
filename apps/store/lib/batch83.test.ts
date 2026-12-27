import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 83: كتم إشعارات متجر متابَع في واجهة المتجر. */
describe('store follow mute UI (batch 83)', () => {
  it('زر كتم/إلغاء كتم ومسار PATCH باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-follows.tsx', import.meta.url), 'utf8');
    expect(src).toContain("method: 'PATCH'");
    expect(src).toContain('notificationsMuted: muted');
    expect(src).toContain('store.storeFollows.mute');
    expect(DICTIONARY['store.storeFollows.mute'].ar)
      .toContain('كتم إشعارات');
    expect(DICTIONARY['store.storeFollows.mute'].en)
      .toBe('Mute this store notifications');
    expect(DICTIONARY['store.storeFollows.muted'].en)
      .toContain('you still follow it');
  });
});
