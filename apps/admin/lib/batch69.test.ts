import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
import { SECTION_PERMISSIONS, canSeeSection } from './logic';

/** الدفعة 69: إدارة إغلاق المتجر في لوحة الإدارة. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('admin store closures (batch 69)', () => {
  it('نص صريح: سبب موثق ومجدول يلغى ونشط ينهى ولا حذف تاريخ', () => {
    const intro = DICTIONARY['admin.storeClosures.intro'];
    expect(intro.ar).toContain('بسبب موثق');
    expect(intro.ar).toContain('المجدول يُلغى والنشط يُنهى مبكراً');
    expect(intro.ar).toContain('التاريخ لا يُحذف');
    expect(intro.en).toContain('documented reason');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('admin.storeClosures.'));
    expect(keys.length).toBeGreaterThanOrEqual(15);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['nav.admin.storeClosures'].ar)
      .toBe('إغلاقات المتاجر');
  });

  it('القسم والتنقل والصلاحية مربوطة والفرض خادمي', () => {
    expect(SECTION_PERMISSIONS.storeClosures).toEqual(['sellers:read']);
    expect(canSeeSection(['sellers:read'], 'storeClosures')).toBe(true);
    expect(canSeeSection(['orders:read'], 'storeClosures')).toBe(false);
    const page = read('app/page.tsx');
    expect(page).toContain("'storeClosures'");
    expect(page).toContain('<AdminStoreClosures');
    const view = read('app/store-closures.tsx');
    expect(view).toContain('admin/store-closures');
    expect(view).toContain('/store-closure/');
    expect(view).toContain("permissions.includes('sellers:write')");
    expect(view).toContain('expectedVersion: target.version');
  });
});
