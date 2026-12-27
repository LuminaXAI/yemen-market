import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 60: متابعة متجر البائع وإشعارات المنتجات الجديدة. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store follows (batch 60)', () => {
  it('قاموس المتابعة كامل عربي/إنجليزي بلا عربية في الإنجليزية', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.storeFollows.'));
    expect(keys.length).toBeGreaterThanOrEqual(15);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en.trim(), key).toBeTruthy();
      expect(DICTIONARY[key].en, key).not.toMatch(/[؀-ۿ]/);
      const vars = (text: string) =>
        [...text.matchAll(/\{v\d+\}/g)].map((m) => m[0]).sort();
      expect(vars(DICTIONARY[key].en), key).toEqual(vars(DICTIONARY[key].ar));
    }
    expect(DICTIONARY['store.storeFollows.subtitle'].en)
      .toContain('no SMS');
  });

  it('زر صفحة متجر وقسم متابعاتي وتنقل ورابط إشعار منتج وBFF', () => {
    const app = read('app/store-app.tsx');
    expect(app).toContain("import('./store-follows')");
    expect(app).toContain("tt('store.storeFollows.nav')");
    expect(app).toContain("view==='storeFollows'");
    expect(app).toContain("link.startsWith('/products/')");

    const section = read('app/store-follows.tsx');
    expect(section).toContain("tt('store.storeFollows.title')");
    expect(section).toContain("tt('store.storeFollows.unfollow')");
    expect(section).toContain("tt('store.storeFollows.followerCount'");
    expect(section).toContain("tt('store.storeFollows.unavailable')");
    expect(section).toContain('customer/store-follows');
    expect(section).toContain('closureNoticeText(item.closure)');

    const page = read('app/stores/[slug]/page.tsx');
    expect(page).toContain('FollowStoreButton');
    expect(page).toContain('store.followerCount');
    const button = read('app/stores/[slug]/follow-button.tsx');
    expect(button).toContain("tt('store.storeFollows.follow')");
    expect(button).toContain("tt('store.storeFollows.following')");
    expect(button).toContain("tt('store.storeFollows.signInFirst')");
    expect(button).toContain('customer/store-follows');

    // BFF يسمح بمسارات customer أصلاً فلا توسيع لازم.
    expect(read('app/api/[...path]/route.ts')).toContain('customer');
  });
});
