import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 79: إشعار بدء/انتهاء إغلاق متجر في نص البائع. */
describe('store closure transition notices seller (batch 79)', () => {
  it('النص يوضح إشعار البدء والانتهاء باللغتين', () => {
    const intro = DICTIONARY['seller.storeSettings.intro'];
    expect(intro.ar).toContain('إشعار داخلي عند بدء الإغلاق المجدول');
    expect(intro.ar).toContain('وعند انتهائه');
    expect(intro.en).toContain('in-app notice when a scheduled closure starts');
    expect(intro.en).toContain('when it ends');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
