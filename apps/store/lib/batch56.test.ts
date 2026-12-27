import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, setCurrentLanguage } from './i18n';
import { questionStatusLabel } from './logic';

/** الدفعة 56: أسئلة المنتج قبل الشراء في واجهة العميل. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store product questions (batch 56)', () => {
  it('قاموس الأسئلة كامل عربي/إنجليزي بلا ناقص', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.questions.'));
    expect(keys.length).toBeGreaterThanOrEqual(35);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['nav.store.questions'].en).toBe('My product questions');
  });

  it('تسميات الحالة تتبدل باللغة وترجع عربية', () => {
    try {
      setCurrentLanguage('en');
      expect(questionStatusLabel('pending')).toBe('Awaiting seller answer');
      expect(questionStatusLabel('answered')).toBe('Answered');
      setCurrentLanguage('ar');
      expect(questionStatusLabel('pending')).toContain('بانتظار');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('مربوط بصفحة منتج وقسم حسابي وتنقل وإشعارات وBFF', () => {
    expect(read('app/products/[id]/page.tsx')).toContain('ProductQuestionsSection');
    expect(read('app/products/[id]/page.tsx')).toContain('/questions?pageSize=10');
    expect(read('app/products/[id]/product-questions.tsx'))
      .toContain('/api/customer/product-questions');
    expect(read('app/products/[id]/product-questions.tsx'))
      .toContain('/api/product-questions/');
    expect(read('app/my-questions.tsx')).toContain("method: 'DELETE'");
    expect(read('app/store-app.tsx')).toContain("view==='questions'");
    expect(read('app/store-app.tsx')).toContain("link.startsWith('/product-questions')");
    expect(read('app/api/[...path]/route.ts')).toContain('product-questions');
  });
});
