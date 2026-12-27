import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 65: تصويت «مفيد» للمراجعات في صفحة المنتج. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store review helpful votes (batch 65)', () => {
  it('نصوص مفيدة صريحة عربي/إنجليزي بلا هويات مصوّتين', () => {
    const note = DICTIONARY['store.product.helpfulNote'];
    expect(note.ar).toContain('صوت واحد لكل عميل');
    expect(note.ar).toContain('لا تظهر هويات المصوّتين');
    expect(note.en).toContain('one vote per customer');
    expect(note.en).not.toMatch(/[؀-ۿ]/);
    for (const key of [
      'store.product.helpful', 'store.product.helpfulVoted',
      'store.product.helpfulFailed', 'store.product.reviewsSortRecent',
      'store.product.reviewsSortHelpful',
    ] as const) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('زر مفيد بحالة تصويتي وترتيب أكثر إفادة في صفحة المنتج', () => {
    const button = read('app/products/[id]/review-helpful.tsx');
    expect(button).toContain('review-helpful-votes');
    expect(button).toContain('/helpful');
    expect(button).toContain('aria-pressed');
    const page = read('app/products/[id]/page.tsx');
    expect(page).toContain('ReviewHelpfulButton');
    expect(page).toContain('sort=helpful');
    expect(page).toContain('helpfulCount');
  });
});
