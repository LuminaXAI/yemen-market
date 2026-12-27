import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
import { closureNoticeText, type PublicSellerClosure } from './logic';

/** الدفعة 55: تنبيه إغلاق متجر مؤقت في واجهة العميل. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const active: PublicSellerClosure = {
  state: 'active',
  startsAt: '2026-12-21T06:00:00.000Z',
  endsAt: '2026-12-23T06:00:00.000Z',
  messageAr: 'إجازة قصيرة',
  messageEn: 'Short break',
  timezone: 'Asia/Aden',
};

describe('store closure notices (batch 55)', () => {
  it('نص الإغلاق النشط عربي/إنجليزي مع رسالة البائع وfallback صريح', () => {
    expect(closureNoticeText(active, 'ar')).toContain('مغلق مؤقتاً حتى');
    expect(closureNoticeText(active, 'ar')).toContain('إجازة قصيرة');
    expect(closureNoticeText(active, 'en')).toContain('Temporarily closed until');
    expect(closureNoticeText(active, 'en')).toContain('Short break');
    // رسالة إنجليزية غائبة: fallback للعربية لا اختراع ترجمة.
    expect(closureNoticeText({ ...active, messageEn: null }, 'en'))
      .toContain('إجازة قصيرة');
    expect(closureNoticeText(null, 'ar')).toBe('');
    const scheduled = closureNoticeText(
      { ...active, state: 'scheduled' }, 'en',
    );
    expect(scheduled).toContain('Will close temporarily from');
  });

  it('قاموس تنبيهات الإغلاق كامل', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.closure.'));
    expect(keys.length).toBeGreaterThanOrEqual(5);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim()).toBeTruthy();
      expect(DICTIONARY[key].en.trim()).toBeTruthy();
    }
  });

  it('التنبيه مربوط ببطاقات وبحث وسلة وصفحتي متجر ومنتج وتصنيف', () => {
    expect(read('app/store-app.tsx')).toContain('closureNoticeText');
    expect(read('app/store-app.tsx')).toContain('dataText(b.messageAr, b.messageEn)');
    expect(read('app/stores/[slug]/page.tsx')).toContain('seller.closure');
    expect(read('app/products/[id]/page.tsx')).toContain('sellerClosure');
    expect(read('app/categories/[slug]/page.tsx')).toContain('sellerClosure');
  });
});
