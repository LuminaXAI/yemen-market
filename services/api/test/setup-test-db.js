/**
 * لكل ملف اختبار: استنساخ قاعدة مستقلة من القالب المُرحَّل والمزروع
 * وتوجيه DATABASE_URL/DIRECT_URL إليها قبل إنشاء أي تطبيق Nest.
 * الحذف في global-teardown. لا حالة مشتركة بين الملفات.
 */
const path = require('node:path');
const { Client } = require('pg');
const {
  TEMPLATE_DB,
  withDatabase,
  baseUrls,
  assertTestDatabase,
} = require('./test-db-env');

beforeAll(async () => {
  const testPath = expect.getState().testPath || 'unknown';
  const slug = path
    .basename(testPath)
    .replace(/\.spec\.ts$/, '')
    .replace(/[^a-z0-9]+/gi, '_')
    .toLowerCase();
  const cloneDb = `yemen_market_test_${slug}`;
  assertTestDatabase(cloneDb);
  const { direct, app } = baseUrls();
  const admin = new Client({ connectionString: withDatabase(direct, 'postgres') });
  await admin.connect();
  try {
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [cloneDb],
    );
    await admin.query(`DROP DATABASE IF EXISTS "${cloneDb}"`);
    await admin.query(
      `CREATE DATABASE "${cloneDb}" TEMPLATE "${TEMPLATE_DB}"`,
    );
  } finally {
    await admin.end();
  }
  process.env.DATABASE_URL = withDatabase(app, cloneDb);
  process.env.DIRECT_URL = withDatabase(direct, cloneDb);
  process.env.NODE_ENV = 'test';
  process.env.AUTH_DEV_OTP_EXPOSE = 'true';
  process.env.PRODUCT_IMAGE_CLEANUP_ENABLED = 'false';
  process.env.PRODUCT_IMAGE_SIGNING_SECRET =
    'test-only-image-signing-secret-0123456789abcdef';
  const fs = require('node:fs');
  const os = require('node:os');
  process.env.PRODUCT_IMAGE_STORAGE_DIR = fs.mkdtempSync(
    path.join(os.tmpdir(), `ym-images-${slug}-`),
  );
  process.env.PAYMENT_RECEIPT_STORAGE_DIR = fs.mkdtempSync(
    path.join(os.tmpdir(), `ym-receipts-${slug}-`),
  );
  process.env.EVIDENCE_STORAGE_DIR = fs.mkdtempSync(
    path.join(os.tmpdir(), `ym-evidence-${slug}-`),
  );
  process.env.SUPPORT_STORAGE_DIR = fs.mkdtempSync(
    path.join(os.tmpdir(), `ym-support-${slug}-`),
  );
  process.env.EVIDENCE_SIGNING_SECRET =
    'test-only-evidence-signing-secret-0123456789abcdef';
  process.env.PAYMENT_RECEIPT_SIGNING_SECRET =
    'test-only-receipt-signing-secret-0123456789abcdef';
  process.env.MANUAL_PAYMENT_EXPIRY_ENABLED = 'false';
  // الدفعة 26: مفتاح نسخ تجريبي موسوم للاختبار فقط ونسخ معزولة
  // لكل ملف، وفحص واجهات معطّل (لا واجهات في بيئة الاختبار).
  process.env.BACKUP_ENCRYPTION_KEY =
    'demo-test-only-backup-key-0123456789abcdef';
  process.env.BACKUP_KEY_IS_DEMO = 'true';
  process.env.BACKUP_DIR = fs.mkdtempSync(
    path.join(os.tmpdir(), `ym-backups-${slug}-`),
  );
  process.env.ACCOUNT_EXPORT_STORAGE_DIR = fs.mkdtempSync(
    path.join(os.tmpdir(), `ym-exports-${slug}-`),
  );
  process.env.OPS_FRONTEND_HEALTH_ENABLED = 'false';
  process.env.BACKUP_SCHEDULE_ENABLED = 'false';
});
