import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 73: إشعارات إتاحة السائق في نص الواجهة. */
describe('driver availability notifications (batch 73)', () => {
  it('النص يوضح إشعار الإدارة وإشعار منع التعيين باللغتين', () => {
    const intro = DICTIONARY['driver.availability.intro'];
    expect(intro.ar).toContain('إشعار داخلي عند تغيّر إتاحتك');
    expect(intro.ar).toContain('إن مُنع تعيينك');
    expect(intro.en).toContain('in-app notice');
    expect(intro.en).toContain('assignment is blocked');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
