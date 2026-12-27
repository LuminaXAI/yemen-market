import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

/**
 * الدفعة 41 — حارس سكربت محاكاة يوم التشغيل: يرفض أي قاعدة
 * غير معزولة/اختبار قبل أي اتصال أو طلب، فلا يلمس تطويراً أو
 * إنتاجاً أبداً. المحاكاة الكاملة ضد قاعدة معزولة في
 * scripts/launch-simulation.mjs ونتائجها في BATCH-41-REPORT.
 */
describe('Launch simulation script guard (batch 41)', () => {
  const script = path.join(__dirname, '..', 'scripts', 'launch-simulation.mjs');

  function run(env: Record<string, string | undefined>) {
    return spawnSync(process.execPath, [script, 'main'], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 30_000,
    });
  }

  it('يرفض قاعدة غير اختبار صراحة', () => {
    const res = run({
      SIM_DIRECT_URL: 'postgresql://demo:demo@127.0.0.1:54329/yemen_market',
    });
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain(
      'Refusing non-test database: yemen_market',
    );
  });

  it('يرفض غياب رابط القاعدة المعزولة', () => {
    const res = run({ SIM_DIRECT_URL: undefined });
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain('SIM_DIRECT_URL is required');
  });
});
