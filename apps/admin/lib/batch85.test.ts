import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 85: نص إدارة تعديل نهاية إعلان نشط. */
describe('active announcement end adjust admin UI (batch 85)', () => {
  it('نص إشعار تعديل نهاية الإعلان النشط باللغتين', () => {
    const src = readFileSync(
      new URL('../app/seller-announcements.tsx', import.meta.url),
      'utf8');
    expect(src).toContain('admin.sellerAnnouncements.activeEndNote');
    expect(DICTIONARY['admin.sellerAnnouncements.activeEndNote'].ar)
      .toContain('تعديل نهاية إعلان نشط');
    expect(DICTIONARY['admin.sellerAnnouncements.activeEndNote'].en)
      .toContain('governs the expiry notice');
  });
});
