import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARY } from './i18n';

/** الدفعة 75: نافذة التوصيل في معاينة الإتمام. */
describe('delivery window preview (batch 75)', () => {
  it('قاموس معاينة كامل وربط إرسال وعرض', () => {
    const entry = DICTIONARY['store.deliveryWindow.preview'];
    expect(entry.ar).toContain('المعاينة');
    expect(entry.en).toContain('preview');
    expect(entry.en).not.toMatch(/[؀-ۿ]/);
    const app = readFileSync(
      join(process.cwd(), 'app/store-app.tsx'), 'utf8');
    expect(app).toContain('shown.deliveryWindow');
    expect(app).toContain('deliveryWindow:{date:windowDate,code:windowCode}');
    const logic = readFileSync(
      join(process.cwd(), 'lib/logic.ts'), 'utf8');
    expect(logic).toContain('deliveryWindow?:');
  });
});
