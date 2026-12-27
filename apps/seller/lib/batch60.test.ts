import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 60: عدد متابعين مجمل في تقارير البائع بلا قائمة عملاء. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('seller follower count (batch 60)', () => {
  it('مفاتيح المتابعين كاملة عربي/إنجليزي وبلا تسرب store.*', () => {
    for (const key of [
      'seller.reports.followers', 'seller.reports.followers-note',
    ]) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
    }
    expect(DICTIONARY['seller.reports.followers-note'].en)
      .toContain('no customer list');
    expect(Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.storeFollows.'))).toEqual([]);
  });

  it('التقارير تعرض العدد المجمل وملاحظته فقط', () => {
    const reports = read('app/reports.tsx');
    expect(reports).toContain('data.followerCount');
    expect(reports).toContain("tt('seller.reports.followers')");
    expect(reports).toContain("tt('seller.reports.followers-note')");
    expect(reports).not.toContain('store-follows');
  });
});
