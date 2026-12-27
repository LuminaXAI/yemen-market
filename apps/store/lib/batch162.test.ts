import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
/** الدفعة 162: نقطة لقاء العميل أثناء خروج الشحنة. */
describe('store meeting point UI (batch 162)', () => {
  it('محرر نقطة اللقاء ومساره ونصه باللغتين', () => {
    const src = readFileSync(
      new URL('../app/store-app.tsx', import.meta.url), 'utf8');
    expect(src).toContain('customer/orders/${order.id}/meeting-point');
    expect(src).toContain('store.meetingPoint.title');
    expect(src).toContain('MeetingPointEditor');
    expect(DICTIONARY['store.meetingPoint.title'].ar)
      .toContain('نقطة اللقاء');
    expect(DICTIONARY['store.meetingPoint.title'].en)
      .toContain('Meeting point');
    expect(DICTIONARY['store.meetingPoint.note'].en)
      .toContain('not an address or fee change');
  });
});
