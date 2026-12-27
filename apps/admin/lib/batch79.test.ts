import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 79: إشعار بدء/انتهاء إغلاق متجر في نص الإدارة. */
describe('store closure transition notices admin (batch 79)', () => {
  it('النص يوضح إشعار sellers:read باللغتين', () => {
    const intro = DICTIONARY['admin.storeClosures.intro'];
    expect(intro.ar).toContain('sellers:read');
    expect(intro.ar).toContain('عند بدء إغلاق مجدول وعند انتهائه');
    expect(intro.en).toContain('sellers:read admins get an in-app notice');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
