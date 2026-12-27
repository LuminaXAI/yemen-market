import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, setCurrentLanguage } from './i18n';
import { reorderReasonLabel, reorderStatusLabel } from './logic';

/** الدفعة 57: إعادة الطلب إلى السلة في واجهة العميل. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store reorder to cart (batch 57)', () => {
  it('قاموس إعادة الطلب كامل عربي/إنجليزي بلا ناقص', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.reorder.'));
    expect(keys.length).toBeGreaterThanOrEqual(24);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
    }
    // التأكيد يوضح الإضافة للسلة وعدم إنشاء طلب أو دفع.
    expect(DICTIONARY['store.reorder.confirm'].ar).toContain('سلتك');
    expect(DICTIONARY['store.reorder.confirm'].en).toContain('No new order');
  });

  it('تسميات الحالة والسبب تتبدل باللغة وترجع عربية', () => {
    try {
      setCurrentLanguage('en');
      expect(reorderStatusLabel('added')).toBe('Added in full');
      expect(reorderStatusLabel('partial')).toBe('Added partially');
      expect(reorderStatusLabel('skipped')).toBe('Skipped');
      expect(reorderReasonLabel('out_of_stock')).toBe('Out of stock');
      expect(reorderReasonLabel('seller_suspended'))
        .toContain('suspended');
      setCurrentLanguage('ar');
      expect(reorderStatusLabel('added')).toContain('أُضيف');
      expect(reorderReasonLabel('cart_total_limit')).toContain('السلة');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('زر وتأكيد ونتائج لكل عنصر وذهاب للسلة ومفتاح عدم تكرار وBFF', () => {
    const app = read('app/store-app.tsx');
    expect(app).toContain("tt('store.reorder.button')");
    expect(app).toContain("tt('store.reorder.confirm'");
    expect(app).toContain('orders/${o.id}/reorder');
    expect(app).toContain('idempotencyKey:reorderKeys.current[o.id]');
    expect(app).toContain("tt('store.reorder.resultTitle')");
    expect(app).toContain('reorderReasonLabel');
    expect(app).toContain("tt('store.reorder.priceChanged'");
    expect(app).toContain('closureNoticeText(i.sellerClosure)');
    expect(app).toContain("tt('store.reorder.goToCart')");
    // BFF يسمح بمسارات orders أصلاً فيشمل إعادة الطلب.
    expect(read('app/api/[...path]/route.ts')).toContain('orders');
  });
});
