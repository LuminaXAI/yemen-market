import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 163: سجل محاولة تواصل السائق. */
describe('driver contact attempt UI (batch 163)', () => {
  it('نموذج المحاولة ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/driver-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('driver/shipments/${s.id}/contact-attempt');
    expect(src).toContain('driver.contactAttempt.title');
    expect(src).toContain('contactAttemptCount');
    expect(src).toContain('answered_coming');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('contact-attempt');
    expect(DICTIONARY['driver.contactAttempt.title'].ar)
      .toContain('محاولة تواصل');
    expect(DICTIONARY['driver.contactAttempt.title'].en)
      .toContain('contact attempt');
    expect(DICTIONARY['driver.contactAttempt.help'].en)
      .toContain('no shipment or fee change');
  });
});
