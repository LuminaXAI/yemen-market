import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
import { buildCheckoutBody } from './logic';

/** الدفعتان 71 و72: إعلان المتجر ونافذة التوصيل في المتجر. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('store announcement and delivery window (71-72)', () => {
  it('نص صريح: تفضيل لا وعد وقاموس كامل', () => {
    const intro = DICTIONARY['store.deliveryWindow.intro'];
    expect(intro.ar).toContain('لا وعد موعد مضمون');
    expect(intro.ar).toContain('لا رسم إضافي');
    expect(intro.en).not.toMatch(/[؀-ۿ]/);
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('store.deliveryWindow.'));
    expect(keys.length).toBeGreaterThanOrEqual(11);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.length).toBeGreaterThan(0);
      expect(DICTIONARY[key].en).not.toMatch(/[؀-ۿ]/);
    }
  });

  it('جسم الإتمام يحمل النافذة والإعلان في صفحة المتجر والتعديل في الطلبات', () => {
    const body = buildCheckoutBody({
      addressId: 'a1', paymentMethod: 'cod',
      deliveryWindow: { date: '2026-12-23', code: 'morning' },
    });
    expect(body.deliveryWindow)
      .toEqual({ date: '2026-12-23', code: 'morning' });
    const app = read('app/store-app.tsx');
    expect(app).toContain('store.deliveryWindow.title');
    expect(app).toContain('customer/orders/${order.id}/delivery-window');
    const storePage = read('app/stores/[slug]/page.tsx');
    expect(storePage).toContain('/announcement');
    expect(storePage).toContain('store.announcement.title');
  });
});
