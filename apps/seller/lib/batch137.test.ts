import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 137: إيقاف كل إعلانات البائع. */
describe('seller stop all announcements UI (batch 137)', () => {
  it('زر الإيقاف الجماعي ومساره ونصه باللغتين', () => {
    const src = readFileSync(new URL('../app/announcements.tsx', import.meta.url), 'utf8');
    expect(src).toContain("api('seller/announcements/stop-all'");
    expect(src).toContain('seller.announcements.stopAll');
    expect(DICTIONARY['seller.announcements.stopAll'].ar).toContain('إيقاف كل إعلاناتي');
    expect(DICTIONARY['seller.announcements.stopAll'].en).toContain('Stop all my announcements');
    expect(DICTIONARY['seller.announcements.stopAllNote'].en).toContain('no follower notification');
  });
});
