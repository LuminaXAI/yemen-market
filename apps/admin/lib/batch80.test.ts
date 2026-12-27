import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 80: إشعار انتهاء إعلان نشط في نص الإدارة. */
describe('announcement expiry notice admin (batch 80)', () => {
  it('النص يوضح إشعار البائع عند الانتهاء باللغتين', () => {
    const intro = DICTIONARY['admin.sellerAnnouncements.intro'];
    expect(intro.ar).toContain('يُشعَر به البائع داخلياً مرة واحدة');
    expect(intro.en).toContain('notifies the seller in-app once');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
