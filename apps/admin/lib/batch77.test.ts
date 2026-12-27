import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 77: تنقل صفحات فعلي في قوائم الإدارة الثلاث. */
describe('admin server pagination UI (batch 77)', () => {
  it('المكونات الثلاثة ترسل page وتعرض السابق/التالي', () => {
    for (const file of [
      'store-closures.tsx', 'driver-availability.tsx',
      'seller-announcements.tsx',
    ]) {
      const src = readFileSync(
        new URL(`../app/${file}`, import.meta.url), 'utf8');
      expect(src).toContain('page: String(nextPage)');
      expect(src).toContain("tt('admin.app.previous')");
      expect(src).toContain("tt('admin.app.next')");
      expect(src).toContain('totalPages');
      expect(src).not.toContain("page: '1'");
    }
    expect(DICTIONARY['admin.app.previous'].ar).toBe('السابق');
    expect(DICTIONARY['admin.app.next'].en).toBe('Next');
  });
});
