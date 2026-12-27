import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, setCurrentLanguage } from './i18n';
import {
  savedListAddStatusLabel, savedListDisplayName, savedListReasonLabel,
  savedListStatusLabel,
} from './logic';

/** الدفعة 59: قوائم التسوق المحفوظة والحفظ لاحقاً في واجهة العميل. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store saved shopping lists (batch 59)', () => {
  it('قاموس القوائم المحفوظة كامل عربي/إنجليزي بلا ناقص', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.savedLists.'));
    expect(keys.length).toBeGreaterThanOrEqual(50);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['store.savedLists.subtitle'].en)
      .toContain('no public sharing');
    expect(DICTIONARY['store.savedLists.moveConfirm'].en)
      .toContain('no order is created');
  });

  it('تسميات الافتراضية والحالة والسبب تتبدل باللغة وترجع عربية', () => {
    try {
      setCurrentLanguage('en');
      expect(savedListDisplayName({ name: 'الحفظ لاحقاً', isDefault: true }))
        .toBe('Save for later');
      expect(savedListDisplayName({ name: 'هدايا', isDefault: false }))
        .toBe('هدايا');
      expect(savedListStatusLabel('available')).toBe('Available');
      expect(savedListStatusLabel('unavailable')).toContain('unavailable');
      expect(savedListReasonLabel('seller_suspended')).toContain('suspended');
      expect(savedListAddStatusLabel('partial')).toBe('Added partially');
      setCurrentLanguage('ar');
      expect(savedListDisplayName({ name: 'x', isDefault: true }))
        .toBe('الحفظ لاحقاً');
      expect(savedListReasonLabel('cart_total_limit')).toContain('السلة');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('قسم وتنقل وزر سلة وإضافة من منتج ونتائج لكل سطر وBFF', () => {
    const app = read('app/store-app.tsx');
    expect(app).toContain("import('./saved-lists')");
    expect(app).toContain("tt('store.savedLists.nav')");
    expect(app).toContain("view==='savedLists'");
    expect(app).toContain('save-for-later');
    expect(app).toContain("tt('store.savedLists.saveForLater')");
    expect(app).toContain('idempotencyKey:saveKeys.current[scope]');

    const section = read('app/saved-lists.tsx');
    expect(section).toContain("tt('store.savedLists.title')");
    expect(section).toContain("tt('store.savedLists.create')");
    expect(section).toContain("tt('store.savedLists.rename')");
    expect(section).toContain("tt('store.savedLists.deleteList')");
    expect(section).toContain('savedListStatusLabel(line.status)');
    expect(section).toContain("tt('store.savedLists.priceChanged'");
    expect(section).toContain('closureNoticeText(line.sellerClosure)');
    expect(section).toContain("tt('store.savedLists.addAllKeep')");
    expect(section).toContain("tt('store.savedLists.addAllMove')");
    expect(section).toContain("tt('store.savedLists.resultTitle')");
    expect(section).toContain('savedListReasonLabel');
    expect(section).toContain("tt('store.savedLists.goToCart')");
    expect(section).toContain('/add-to-cart');
    expect(section).toContain('/move');

    const product = read('app/products/[id]/product-actions.tsx');
    expect(product).toContain("tt('store.savedLists.addToList')");
    expect(product).toContain('customer/saved-lists');
    expect(product).toContain('savedListDisplayName(l)');

    // BFF يسمح بمسارات customer وcart أصلاً فلا توسيع لازم.
    const bff = read('app/api/[...path]/route.ts');
    expect(bff).toContain('customer');
    expect(bff).toContain('cart');
  });
});
