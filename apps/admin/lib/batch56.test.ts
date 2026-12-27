import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY, setCurrentLanguage } from './i18n';
import { canSeeSection, questionStatusLabel } from './logic';

/** الدفعة 56: إشراف أسئلة المنتجات في واجهة الإدارة. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('admin product question moderation (batch 56)', () => {
  it('قاموس الإشراف كامل عربي/إنجليزي بلا ناقص', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('admin.questions.'));
    expect(keys.length).toBeGreaterThanOrEqual(28);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['nav.admin.productQuestions'].en)
      .toBe('Product question moderation');
  });

  it('تسميات الحالة تتبدل باللغة وترجع عربية', () => {
    try {
      setCurrentLanguage('en');
      expect(questionStatusLabel('deleted')).toBe('Deleted by owner');
      setCurrentLanguage('ar');
      expect(questionStatusLabel('hidden')).toBe('مخفي');
    } finally {
      setCurrentLanguage('ar');
    }
  });

  it('قسم الإشراف بصلاحية support:read واجهةً وخادمياً أصلاً', () => {
    expect(canSeeSection(['support:read'], 'productQuestions')).toBe(true);
    expect(canSeeSection(['reports:read'], 'productQuestions')).toBe(false);
    expect(canSeeSection(undefined, 'productQuestions')).toBe(false);
  });

  it('مربوط بقسم وتنقل وإشعارات', () => {
    expect(read('app/page.tsx')).toContain("section==='productQuestions'");
    expect(read('app/page.tsx'))
      .toContain("link.startsWith('/product-questions')");
    expect(read('app/product-questions.tsx'))
      .toContain('/api/admin/product-questions');
    expect(read('app/product-questions.tsx'))
      .toContain('/api/admin/product-question-reports');
  });
});
