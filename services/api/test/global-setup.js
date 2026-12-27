/**
 * إعداد قالب قاعدة الاختبار مرة واحدة: حذف قواعد اختبار سابقة، إنشاء
 * قالب فارغ، ترحيلات Prisma من الصفر، صلاحيات مستخدم التطبيق الأقل
 * صلاحيات، ثم Seed تجريبي موسوم. أي فشل يوقف الاختبارات صراحة.
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { Client } = require('pg');
const {
  TEMPLATE_DB,
  withDatabase,
  baseUrls,
  assertTestDatabase,
} = require('./test-db-env');

async function dropTestDatabases(admin) {
  const { rows } = await admin.query(
    "SELECT datname FROM pg_database WHERE datname LIKE 'yemen_market_test%'",
  );
  for (const { datname } of rows) {
    assertTestDatabase(datname);
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [datname],
    );
    await admin.query(`DROP DATABASE IF EXISTS "${datname}"`);
  }
}

module.exports = async () => {
  const { direct, app } = baseUrls();
  const migratorUser = new URL(direct).username;
  const appUser = new URL(app).username;
  const admin = new Client({ connectionString: withDatabase(direct, 'postgres') });
  await admin.connect();
  try {
    await dropTestDatabases(admin);
    assertTestDatabase(TEMPLATE_DB);
    await admin.query(
      `CREATE DATABASE "${TEMPLATE_DB}" OWNER "${migratorUser}"`,
    );
  } finally {
    await admin.end();
  }

  const templateDirect = withDatabase(direct, TEMPLATE_DB);
  const templateApp = withDatabase(app, TEMPLATE_DB);
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: templateApp,
    DIRECT_URL: templateDirect,
  };
  const apiRoot = path.join(__dirname, '..');
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: apiRoot,
    env,
    stdio: 'inherit',
  });

  // صلاحيات التطبيق الأقل صلاحيات كما في الإعداد المحلي، داخل القالب
  // حتى ترثها نسخ كل ملف اختبار.
  const template = new Client({ connectionString: templateDirect });
  await template.connect();
  try {
    await template.query(
      `GRANT CONNECT ON DATABASE "${TEMPLATE_DB}" TO "${appUser}"`,
    );
    await template.query(`GRANT USAGE ON SCHEMA public TO "${appUser}"`);
    await template.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appUser}"`,
    );
    await template.query(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appUser}"`,
    );
    await template.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${migratorUser}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${appUser}"`,
    );
    await template.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${migratorUser}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${appUser}"`,
    );
  } finally {
    await template.end();
  }

  execFileSync(
    'npx',
    ['ts-node', '--transpile-only', 'prisma/seed.ts'],
    { cwd: apiRoot, env, stdio: 'inherit' },
  );
};
