import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, setCurrentLanguage } from './i18n';
import {
  buildCountLinesBody, parseCountedQuantity, stockCountStatusLabel,
  STOCK_MOVEMENT_LABEL,
} from './logic';

/** الدفعة 58: جرد مخزون البائع في الواجهة. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('seller stock count (batch 58)', () => {
  it('قاموس الجرد كامل عربي/إنجليزي بلا ناقص ولا عربية في الإنجليزية', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('seller.stockCount.'));
    expect(keys.length).toBeGreaterThanOrEqual(35);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
      const vars = (text: string) =>
        [...text.matchAll(/\{v\d+\}/g)].map((m) => m[0]).sort();
      expect(vars(DICTIONARY[key].en), key).toEqual(vars(DICTIONARY[key].ar));
    }
  });

  it('تسميات الحالة وحركة التسوية تتبدل باللغة وترجع عربية', () => {
    try {
      setCurrentLanguage('en');
      expect(stockCountStatusLabel('ready')).toBe('Ready to apply');
      expect(stockCountStatusLabel('applied')).toBe('Applied');
      expect(STOCK_MOVEMENT_LABEL.stock_count_adjust)
        .toBe('Stock count adjustment');
      setCurrentLanguage('ar');
      expect(stockCountStatusLabel('ready')).toBe('جاهزة للتطبيق');
      expect(STOCK_MOVEMENT_LABEL.stock_count_adjust)
        .toBe('تسوية جرد مخزون');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('عدّ مدخل: فارغ غير مدخل، سالب وكسري وضخم مرفوض، جسم الأسطر صارم', () => {
    expect(parseCountedQuantity('')).toBeUndefined();
    expect(parseCountedQuantity(' 12 ')).toBe(12);
    expect(parseCountedQuantity('0')).toBe(0);
    expect(parseCountedQuantity('-1')).toBeNull();
    expect(parseCountedQuantity('1.5')).toBeNull();
    expect(parseCountedQuantity('1000001')).toBeNull();
    expect(buildCountLinesBody({ a: '3', b: '' }, 2)).toEqual({
      lines: [{ lineId: 'a', countedQuantity: 3 }], expectedVersion: 2,
    });
    expect(buildCountLinesBody({ a: '-1' }, 2)).toBeNull();
    expect(buildCountLinesBody({ a: '' }, 2)).toBeNull();
  });

  it('مربوط بقسم المخزون ومسارات BFF للبائع وتأكيد تطبيق صريح', () => {
    const inventory = read('app/inventory.tsx');
    expect(inventory).toContain('StockCountSection');
    expect(inventory).toContain('seller/inventory/stock-counts');
    expect(inventory).toContain('refresh-snapshot');
    expect(inventory).toContain("tt('seller.stockCount.applyConfirm')");
    expect(inventory).toContain('window.confirm');
    // BFF يسمح seller/* أصلاً فلا توسيع جديد لازم.
    expect(read('app/api/[...path]/route.ts'))
      .toContain('/^seller\\//.test(path)');
  });
});
