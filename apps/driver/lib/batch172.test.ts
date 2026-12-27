import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 172: إعلان السائق الوصول المتوقع. */
describe('driver arrival ETA UI (batch 172)', () => {
  it('نموذج الوصول ومساره ونصه باللغتين وعرض العميل', () => {
    const src = readFileSync(
      new URL('../app/driver-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('driver/shipments/${s.id}/arrival-eta');
    expect(src).toContain('driver.arrivalEta.title');
    expect(src).toContain('arrivalEtaMinutes');
    const bff = readFileSync(
      new URL('../app/api/[...path]/route.ts', import.meta.url),
      'utf8');
    expect(bff).toContain('arrival-eta');
    const store = readFileSync(
      new URL('../../store/app/store-app.tsx', import.meta.url),
      'utf8');
    expect(store).toContain('store.arrivalEta.title');
    expect(store).toContain('arrivalEtaMinutes');
    expect(DICTIONARY['driver.arrivalEta.title'].ar)
      .toContain('الوصول المتوقع');
    expect(DICTIONARY['driver.arrivalEta.title'].en)
      .toContain('arrival ETA');
    expect(DICTIONARY['driver.arrivalEta.help'].en)
      .toContain('not a promise');
  });
});
