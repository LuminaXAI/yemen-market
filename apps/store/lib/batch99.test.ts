import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 99: كتم/إلغاء كتم كل المتاجر في واجهة المتجر. */
describe('store follows mute all UI (batch 99)', () => {
  it('زرا كتم الكل وإلغائه ومسارهما باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-follows.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('customer/store-follows', {");
    expect(src).toContain("method: 'PATCH'");
    expect(src).toContain('store.storeFollows.muteAll');
    expect(src).toContain('store.storeFollows.unmuteAll');
    expect(src).toContain('store.storeFollows.muteAllNote');
    expect(DICTIONARY['store.storeFollows.muteAll'].ar)
      .toContain('كتم كل المتاجر المتابَعة');
    expect(DICTIONARY['store.storeFollows.muteAll'].en)
      .toBe('Mute all followed stores');
    expect(DICTIONARY['store.storeFollows.unmuteAll'].en)
      .toBe('Unmute all followed stores');
    expect(DICTIONARY['store.storeFollows.muteAllNote'].en)
      .toContain('will not be touched');
  });
});
