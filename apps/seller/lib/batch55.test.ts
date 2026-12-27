import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';
import {
  adenLocalInputToIso, CLOSURE_STATE_LABEL, isoToAdenLocalInput,
} from './logic';

/** الدفعة 55: إعدادات متجر البائع — إغلاق مؤقت بتوقيت عدن. */
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('seller store closure settings (batch 55)', () => {
  it('حقل الموعد يُفسَّر بتوقيت عدن UTC+3 لا توقيت الجهاز', () => {
    expect(adenLocalInputToIso('2026-12-22T09:00'))
      .toBe('2026-12-22T06:00:00.000Z');
    expect(isoToAdenLocalInput('2026-12-22T06:00:00.000Z'))
      .toBe('2026-12-22T09:00');
    expect(adenLocalInputToIso('ليس موعداً')).toBeNull();
    expect(adenLocalInputToIso('')).toBeNull();
  });

  it('قاموس إعدادات المتجر كامل عربي/إنجليزي وتسميات الحالات', () => {
    const keys = Object.keys(DICTIONARY)
      .filter((k) => k.startsWith('seller.storeSettings.'));
    expect(keys.length).toBeGreaterThanOrEqual(25);
    for (const key of keys) {
      expect(DICTIONARY[key].ar.trim()).toBeTruthy();
      expect(DICTIONARY[key].en.trim()).toBeTruthy();
      expect(DICTIONARY[key].en).not.toBe(DICTIONARY[key].ar);
    }
    expect(DICTIONARY['nav.seller.storeSettings'].ar).toBe('إعدادات المتجر');
    expect(CLOSURE_STATE_LABEL.active).toBeTruthy();
    expect(CLOSURE_STATE_LABEL.scheduled).toBeTruthy();
  });

  it('قسم إعدادات المتجر مربوط بتبويب ومسارات BFF البائع', () => {
    const app = read('app/seller-app.tsx');
    expect(app).toContain("id: 'storeSettings'");
    expect(app).toContain('<StoreSettings say={showToast} />');
    expect(app).toContain("link.startsWith('/store-settings')");
    const section = read('app/store-settings.tsx');
    expect(section).toContain('/api/seller/store-closure');
    expect(section).toContain('/cancel');
    expect(section).toContain('/end');
    expect(section).toContain('adenLocalInputToIso');
    expect(section).toContain('idempotencyKey');
  });
});
