import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 80: إشعار انتهاء إعلان نشط في نص البائع. */
describe('announcement expiry notice seller (batch 80)', () => {
  it('النص يوضح إشعار الانتهاء باللغتين', () => {
    const intro = DICTIONARY['seller.announcements.intro'];
    expect(intro.ar).toContain('إشعار داخلي عند انتهاء إعلانك النشط');
    expect(intro.en).toContain('in-app notice when your active announcement expires');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
