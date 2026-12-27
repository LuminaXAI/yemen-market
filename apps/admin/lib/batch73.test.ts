import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 73: إشعارات إتاحة السائقين في نص الإدارة. */
describe('admin driver availability notifications (batch 73)', () => {
  it('النص يوضح إشعار تغير الإتاحة ومنع التعيين باللغتين', () => {
    const intro = DICTIONARY['admin.driverAvailability.intro'];
    expect(intro.ar).toContain('إشعار داخلي عند تغيّر إتاحة سائق');
    expect(intro.ar).toContain('عند منع تعيينه');
    expect(intro.en).toContain('in-app notice');
    expect(intro.en).toContain('assignment is blocked');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
