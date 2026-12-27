import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 76: إشعار انتهاء عدم إتاحة سائق في نص الإدارة. */
describe('driver availability expiry notice admin (batch 76)', () => {
  it('النص يوضح إشعار الانتهاء باللغتين وبلا هواتف', () => {
    const intro = DICTIONARY['admin.driverAvailability.intro'];
    expect(intro.ar).toContain('عند انتهاء مدة عدم إتاحته');
    expect(intro.ar).toContain('بلا أرقام هواتف');
    expect(intro.en).toContain('when unavailability ends');
    expect(intro.en).toContain('without phone numbers');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
