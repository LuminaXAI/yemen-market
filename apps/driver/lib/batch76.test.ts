import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 76: إشعار انتهاء عدم الإتاحة في نص السائق. */
describe('driver availability expiry notice (batch 76)', () => {
  it('النص يوضح إشعار انتهاء المدة باللغتين', () => {
    const intro = DICTIONARY['driver.availability.intro'];
    expect(intro.ar).toContain('عند انتهاء مدة عدم إتاحتك');
    expect(intro.en).toContain('when your unavailability ends');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
