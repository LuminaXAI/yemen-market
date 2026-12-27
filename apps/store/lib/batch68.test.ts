import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 68: «شاهدته مؤخراً» بخصوصية صريحة في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store recently viewed (batch 68)', () => {
  it('نص صريح: خاص بالعميل وإيقاف ومسح ولا تتبع زوار', () => {
    const intro = DICTIONARY['store.recentlyViewed.intro'];
    expect(intro.ar).toContain('خاصة بك وحدك');
    expect(intro.ar).toContain('لا تتبع للزوار');
    expect(intro.ar).toContain('أوقف التسجيل أو امسحها');
    expect(intro.en).toContain('private to you');
    expect(intro.en).toContain('no guest tracking');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.recentlyViewed.'));
    expect(keys.length).toBeGreaterThanOrEqual(20);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('القسم والتنقل وتسجيل مشاهدة صفحة المنتج مربوطة', () => {
    const app = read('app/store-app.tsx');
    expect(app).toContain("'recentlyViewed'");
    expect(app).toContain("tt('store.recentlyViewed.nav')");
    expect(app).toContain('<RecentlyViewedView');
    const actions = read('app/products/[id]/product-actions.tsx');
    expect(actions).toContain('/api/customer/recently-viewed');
    expect(actions).toContain("method:'POST'");
    const view = read('app/recently-viewed.tsx');
    expect(view).toContain('customer/recently-viewed/preference');
    expect(view).toContain("method: 'DELETE'");
    expect(view).toContain('store.recentlyViewed.unavailableNote');
  });
});
