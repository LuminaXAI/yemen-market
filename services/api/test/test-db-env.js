/**
 * بيئة اختبارات PostgreSQL المعزولة (DB-7): لا اختبار يعتمد ذاكرة.
 * قالب واحد مُرحَّل ومزروع (yemen_market_test_template) ونسخة قاعدة
 * مستقلة لكل ملف اختبار تُستنسخ منه، فلا تتلوث الملفات ببعضها ولا
 * تُمس قاعدة التطوير. الأسرار من .env المحلي/البيئة فقط ولا تُطبع.
 */
const fs = require('node:fs');
const path = require('node:path');

const TEMPLATE_DB = 'yemen_market_test_template';

function loadDotEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].trim();
    }
  }
}

function withDatabase(url, database) {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function baseUrls() {
  loadDotEnv();
  const direct = process.env.DIRECT_URL;
  const app = process.env.DATABASE_URL;
  if (!direct || !app) {
    throw new Error(
      'API tests require PostgreSQL: set DIRECT_URL (migrator) and ' +
        'DATABASE_URL (app) in services/api/.env or the environment. ' +
        'There is no in-memory test path (DB-7).',
    );
  }
  return { direct, app };
}

function assertTestDatabase(name) {
  if (!/^yemen_market_test(_[a-z0-9_]+)?$/.test(name)) {
    throw new Error(`Refusing to touch non-test database: ${name}`);
  }
}

module.exports = { TEMPLATE_DB, loadDotEnv, withDatabase, baseUrls, assertTestDatabase };
