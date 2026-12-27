import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 82: نص إدارة يوضح إشعار تعديل نهاية الإغلاق النشط. */
describe('active closure end adjust admin note (batch 82)', () => {
  it('مقدمة الإغلاقات تذكر التمديد/التقصير باللغتين', () => {
    expect(DICTIONARY['admin.storeClosures.intro'].ar)
      .toContain('تمديد/تقصير نهاية النشط');
    expect(DICTIONARY['admin.storeClosures.intro'].en)
      .toContain('extending/shortening an active closure end');
  });
});
