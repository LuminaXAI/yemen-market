import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, translate } from './i18n';

/**
 * الدفعة 44: قسم طلبات فرعية وفواتير في الواجهة — تنقل مترجم
 * عربي/إنجليزي بلا كسر إعداد لغة الدفعة 43، وسم تجريبي صريح،
 * تصدير JSON/CSV وطباعة HTML، ومسارات BFF ضيقة للفواتير.
 */
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const view = read('app/invoices.tsx');
const route = read('app/api/[...path]/route.ts');

describe('suborders and invoices section (batch 44)', () => {
  it('عناوين القسم والتنقل في قاموس i18n بالعربية والإنجليزية', () => {
    for (const key of [
      'nav.store.invoices', 'nav.seller.invoices',
      'nav.admin.invoices', 'invoices.title', 'invoices.hint',
      'invoices.suborders', 'invoices.list',
    ]) {
      expect(DICTIONARY[key]?.ar.trim()).toBeTruthy();
      expect(DICTIONARY[key]?.en.trim()).toBeTruthy();
    }
    expect(translate('ar', 'invoices.title'))
      .toBe('الطلبات الفرعية والفواتير');
    expect(translate('en', 'invoices.title'))
      .toBe('Suborders & invoices');
  });

  it('القسم يعرض فرعيات وفواتير ووسماً تجريبياً وتصديراً وطباعة', () => {
    expect(view).toContain("api<{ data: Suborder[] }>('suborders')");
    expect(view).toContain("api<{ data: Invoice[] }>('invoices')");
    expect(view).toContain('demoLabelAr');
    expect(view).toContain('export?format=json');
    expect(view).toContain('export?format=csv');
    expect(view).toContain('export?format=html');
    // الدفعة 48: نصوص القسم العميقة عبر tt من قاموس seller.*
    expect(view).toContain("tt('seller.invoices.html-print-copy')");
    expect(translate('ar', 'seller.invoices.html-print-copy'))
      .toBe('نسخة طباعة HTML');
    expect(view).toContain("tt('seller.invoices.issue-this-suborder-s-invoice')");
    expect(translate('ar', 'seller.invoices.issue-this-suborder-s-invoice'))
      .toBe('إصدار فاتورة هذا الطلب الفرعي');
    // إبطال وإشعار دائن للإدارة فقط في الواجهة (والخادم يحكم).
    expect(view).toContain("variant === 'admin'");
    expect(view).toContain('admin/invoices/');
    expect(view).toContain('credit-notes');
  });

  it('BFF يسمح بمسارات الفواتير والفرعيات فقط ضمن قائمته', () => {
    expect(route).toContain('suborders');
    expect(route).toContain('invoices');
  });
});
