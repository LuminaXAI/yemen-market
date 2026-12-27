import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, setCurrentLanguage } from './i18n';
import { guardSellerPrivacy, questionStatusLabel } from './logic';

/** الدفعة 56: أسئلة المنتجات في واجهة البائع. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('seller product questions (batch 56)', () => {
  it('قاموس الأسئلة كامل عربي/إنجليزي بلا ناقص', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('seller.questions.'));
    expect(keys.length).toBeGreaterThanOrEqual(25);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['nav.seller.questions'].en).toBe('Product questions');
  });

  it('تسميات الحالة تتبدل باللغة وترجع عربية', () => {
    try {
      setCurrentLanguage('en');
      expect(questionStatusLabel('pending')).toBe('Pending');
      expect(questionStatusLabel('hidden')).toBe('Hidden by admin');
      setCurrentLanguage('ar');
      expect(questionStatusLabel('pending')).toBe('معلّق');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('حارس الخصوصية يحذف هاتف/معرّف عميل من مسار الأسئلة', () => {
    const guarded = guardSellerPrivacy(
      { items: [{ id: 'q1', customerId: 'c1', phone: '+967770000001' }] },
      'seller/product-questions',
    ) as { items: Array<Record<string, unknown>> };
    expect(guarded.items[0].customerId).toBeUndefined();
    expect(guarded.items[0].phone).toBeUndefined();
    expect(guarded.items[0].id).toBe('q1');
  });

  it('مربوط بتبويب وإشعارات وBFF بلاغ فقط', () => {
    expect(read('app/seller-app.tsx')).toContain("tab === 'questions'");
    expect(read('app/seller-app.tsx'))
      .toContain("link.startsWith('/product-questions')");
    expect(read('app/product-questions.tsx'))
      .toContain('/api/seller/product-questions');
    expect(read('app/api/[...path]/route.ts'))
      .toContain('product-questions\\/[^/]+\\/report');
  });
});
