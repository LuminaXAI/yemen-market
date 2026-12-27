import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 81: تعديل إغلاق مجدول يظهر بنافذته الجديدة للإدارة. */
describe('scheduled closure edit admin (batch 81)', () => {
  it('النص يوضح ظهور النافذة المعدّلة باللغتين', () => {
    const intro = DICTIONARY['admin.storeClosures.intro'];
    expect(intro.ar).toContain('تعديل المجدول قبل بدئه يظهر هنا');
    expect(intro.en).toContain('edited before it starts shows here');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
  });
});
