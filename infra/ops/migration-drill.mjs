#!/usr/bin/env node
/**
 * الدفعة 26: تمرين ترحيل ورجوع محلي قابل لإعادة التشغيل.
 * 1) قاعدة سابقة واقعية: ترحيلات حتى الدفعة 25 + Seed + علامة مخزون.
 * 2) نسخة قبل ترحيل مشفرة (مفتاح بيئة تجريبي موسوم) ببصمة.
 * 3) ترقية بكل الترحيلات الحالية وبقاء العلامة.
 * 4) قاعدة فارغة بكل الترحيلات وSeed مرتين وعدّادات إطلاق صفرية.
 * 5) فشل ترحيل محقون ثم رجوع باستعادة النسخة والتحقق من العلامة.
 * قواعد الاختبار فقط (yemen_market_test_*) وتُحذف في النهاية.
 * لا أسرار تُطبع؛ الروابط من services/api/.env أو البيئة.
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const apiRoot = path.join(root, 'services', 'api');
const requireFromApi = createRequire(path.join(apiRoot, 'package.json'));
const { Client } = requireFromApi('pg');

function loadEnv() {
  const envPath = path.join(apiRoot, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
  }
}
loadEnv();
const direct = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!direct) throw new Error('DIRECT_URL or DATABASE_URL is required');
const PGBIN = process.env.PGBIN ?? '/usr/lib/postgresql/16/bin';
const PREV = 'yemen_market_test_migdrill_prev';
const FRESH = 'yemen_market_test_migdrill_fresh';
const ROLLBACK = 'yemen_market_test_migdrill_rollback';
for (const name of [PREV, FRESH, ROLLBACK]) {
  if (!/^yemen_market_test(_[a-z0-9_]+)?$/.test(name)) {
    throw new Error(`Refusing non-test database ${name}`);
  }
}
const withDb = (db) => {
  const u = new URL(direct);
  u.pathname = `/${db}`;
  u.searchParams.delete('schema');
  return u.toString();
};
const results = {};
function check(name, condition, detail = '') {
  results[name] = { ok: Boolean(condition), detail };
  console.log(`${condition ? 'OK ' : 'FAIL'} ${name} ${detail}`);
  if (!condition) throw new Error(`Migration drill failed: ${name}`);
}
async function adminQuery(sql, params = []) {
  const client = new Client({ connectionString: withDb('postgres') });
  await client.connect();
  try {
    return await client.query(sql, params);
  } finally {
    await client.end();
  }
}
async function dropDb(name) {
  await adminQuery(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1',
    [name],
  );
  await adminQuery(`DROP DATABASE IF EXISTS "${name}"`);
}
async function createDb(name) {
  await dropDb(name);
  const owner = new URL(direct).username;
  await adminQuery(`CREATE DATABASE "${name}" OWNER "${owner}"`);
}
function prismaDeploy(db, migrationsDir) {
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: withDb(db),
    DIRECT_URL: withDb(db),
  };
  const args = ['prisma', 'migrate', 'deploy'];
  if (migrationsDir) {
    // نسخة مخطط مؤقتة بمجلد ترحيلات جزئي/مكسور للتمرين فقط،
    // بإعداد Prisma مؤقت حتى لا يفرض إعداد المشروع مخططه الكامل.
    const configPath = path.join(migrationsDir, 'prisma.config.mjs');
    fs.writeFileSync(configPath, `
export default {
  schema: ${JSON.stringify(path.join(migrationsDir, 'schema.prisma'))},
  migrations: { path: ${JSON.stringify(path.join(migrationsDir, 'migrations'))} },
  datasource: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL },
};
`);
    args.push('--config', configPath);
  }
  execFileSync('npx', args, { cwd: apiRoot, env, stdio: 'pipe' });
}
function seed(db) {
  execFileSync('npx', ['ts-node', '--transpile-only', 'prisma/seed.ts'], {
    cwd: apiRoot,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: withDb(db),
      DIRECT_URL: withDb(db),
    },
    stdio: 'pipe',
  });
}
async function scalar(db, sql) {
  const client = new Client({ connectionString: withDb(db) });
  await client.connect();
  try {
    const { rows } = await client.query(sql);
    return rows[0]?.v;
  } finally {
    await client.end();
  }
}
function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function encryptBuffer(data, keyText) {
  const key = createHash('sha256').update(keyText).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([Buffer.from('YMBK0001'), iv, body, cipher.getAuthTag()]);
}
function decryptBuffer(data, keyText) {
  const key = createHash('sha256').update(keyText).digest();
  const iv = data.subarray(8, 20);
  const tag = data.subarray(data.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(data.subarray(20, data.length - 16)),
    decipher.final(),
  ]);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-migdrill-'));
try {
  const migrationsRoot = path.join(apiRoot, 'prisma', 'migrations');
  const allMigrations = fs
    .readdirSync(migrationsRoot)
    .filter((n) => /^\d/.test(n))
    .sort();
  const prevMigrations = allMigrations.filter(
    (n) => !n.includes('batch26'),
  );
  check('migration_counts', allMigrations.length === prevMigrations.length + 1,
    `prev=${prevMigrations.length} all=${allMigrations.length}`);

  // مخطط مؤقت بترحيلات الدفعة 25 فقط لقاعدة سابقة واقعية.
  const prevSchemaDir = path.join(work, 'prev-prisma');
  fs.mkdirSync(path.join(prevSchemaDir, 'migrations'), { recursive: true });
  fs.copyFileSync(
    path.join(apiRoot, 'prisma', 'schema.prisma'),
    path.join(prevSchemaDir, 'schema.prisma'),
  );
  fs.copyFileSync(
    path.join(migrationsRoot, 'migration_lock.toml'),
    path.join(prevSchemaDir, 'migrations', 'migration_lock.toml'),
  );
  for (const name of prevMigrations) {
    fs.cpSync(path.join(migrationsRoot, name), path.join(prevSchemaDir, 'migrations', name), {
      recursive: true,
    });
  }

  await createDb(PREV);
  prismaDeploy(PREV, prevSchemaDir);
  seed(PREV);
  const prevApplied = Number(await scalar(PREV,
    "SELECT COUNT(*)::int AS v FROM _prisma_migrations WHERE finished_at IS NOT NULL"));
  check('previous_database', prevApplied === prevMigrations.length,
    `applied=${prevApplied}`);
  const markerBefore = Number(await scalar(PREV,
    'SELECT COALESCE(SUM(stock),0)::bigint AS v FROM product_variants'));
  const client = new Client({ connectionString: withDb(PREV) });
  await client.connect();
  await client.query(
    "UPDATE product_variants SET stock = stock + 111 WHERE id = (SELECT id FROM product_variants ORDER BY id LIMIT 1)",
  );
  await client.end();
  const marker = markerBefore + 111;

  // نسخة قبل ترحيل مشفرة بمفتاح تجريبي موسوم من البيئة أو التمرين.
  const demoKey =
    process.env.BACKUP_ENCRYPTION_KEY ??
    'demo-migration-drill-key-0123456789abcdef';
  const dumpPath = path.join(work, 'pre-migration.dump');
  execFileSync(path.join(PGBIN, 'pg_dump'), [
    '--format=custom', '--no-owner', '--no-privileges',
    `--file=${dumpPath}`, withDb(PREV),
  ]);
  const encryptedPath = path.join(work, 'pre-migration.ymbk.enc');
  fs.writeFileSync(encryptedPath, encryptBuffer(fs.readFileSync(dumpPath), demoKey), { mode: 0o600 });
  const encryptedSha = sha256File(encryptedPath);
  check('pre_migration_backup', fs.statSync(encryptedPath).size > 0,
    `sha256=${encryptedSha.slice(0, 16)}… demoKey=${demoKey.includes('demo')}`);

  // ترقية القاعدة السابقة بكل الترحيلات وبقاء العلامة.
  prismaDeploy(PREV);
  const upgradedApplied = Number(await scalar(PREV,
    "SELECT COUNT(*)::int AS v FROM _prisma_migrations WHERE finished_at IS NOT NULL"));
  const upgradedStock = Number(await scalar(PREV,
    'SELECT COALESCE(SUM(stock),0)::bigint AS v FROM product_variants'));
  const opsTables = Number(await scalar(PREV,
    "SELECT COUNT(*)::int AS v FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'ops_%'"));
  check('upgrade_preserves_data',
    upgradedApplied === allMigrations.length && upgradedStock === marker && opsTables === 5,
    `applied=${upgradedApplied} stock=${upgradedStock} opsTables=${opsTables}`);

  // قاعدة فارغة: كل الترحيلات وSeed مرتين.
  await createDb(FRESH);
  prismaDeploy(FRESH);
  seed(FRESH);
  seed(FRESH);
  const fresh = {
    migrations: Number(await scalar(FRESH,
      "SELECT COUNT(*)::int AS v FROM _prisma_migrations WHERE finished_at IS NOT NULL")),
    governorates: Number(await scalar(FRESH, 'SELECT COUNT(*)::int AS v FROM governorates')),
    sampleDistricts: Number(await scalar(FRESH,
      'SELECT COUNT(*)::int AS v FROM districts WHERE is_sample')),
    officialDistricts: Number(await scalar(FRESH,
      'SELECT COUNT(*)::int AS v FROM districts WHERE NOT is_sample')),
    commissionBps: Number(await scalar(FRESH,
      'SELECT percent_bps AS v FROM commission_rules WHERE seller_id IS NULL AND is_active ORDER BY effective_from DESC LIMIT 1')),
    demoFees: Number(await scalar(FRESH,
      'SELECT COUNT(*)::int AS v FROM delivery_fee_rules WHERE is_demo')),
    realFees: Number(await scalar(FRESH,
      'SELECT COUNT(*)::int AS v FROM delivery_fee_rules WHERE NOT is_demo')),
    launchReady: Number(await scalar(FRESH,
      "SELECT COUNT(*)::int AS v FROM launch_checklist_items WHERE status='ready'")),
  };
  check('fresh_database_seed_twice',
    fresh.migrations === allMigrations.length &&
      fresh.governorates === 22 &&
      fresh.sampleDistricts === 26 &&
      fresh.officialDistricts === 0 &&
      fresh.commissionBps === 0 &&
      fresh.demoFees === 22 &&
      fresh.realFees === 0 &&
      fresh.launchReady === 0,
    JSON.stringify(fresh));

  // رجوع: استعادة النسخة، حقن ترحيل مكسور يفشل، استعادة ثانية.
  const restoreInto = async (db) => {
    await createDb(db);
    const plain = path.join(work, 'restore.dump');
    fs.writeFileSync(plain, decryptBuffer(fs.readFileSync(encryptedPath), demoKey), { mode: 0o600 });
    execFileSync(path.join(PGBIN, 'pg_restore'), [
      '--no-owner', '--no-privileges', `--dbname=${withDb(db)}`, plain,
    ]);
  };
  await restoreInto(ROLLBACK);
  const brokenDir = path.join(work, 'broken-prisma');
  fs.cpSync(prevSchemaDir, brokenDir, { recursive: true });
  const brokenMigration = path.join(
    brokenDir, 'migrations', '20261219220000_injected_failure',
  );
  fs.mkdirSync(brokenMigration, { recursive: true });
  fs.writeFileSync(
    path.join(brokenMigration, 'migration.sql'),
    'ALTER TABLE "ops_table_that_does_not_exist" ADD COLUMN "x" INTEGER;\n',
  );
  let injectedFailed = false;
  try {
    prismaDeploy(ROLLBACK, brokenDir);
  } catch {
    injectedFailed = true;
  }
  check('injected_migration_failure', injectedFailed);
  await restoreInto(ROLLBACK);
  const rollbackStock = Number(await scalar(ROLLBACK,
    'SELECT COALESCE(SUM(stock),0)::bigint AS v FROM product_variants'));
  const rollbackMigrations = Number(await scalar(ROLLBACK,
    "SELECT COUNT(*)::int AS v FROM _prisma_migrations WHERE finished_at IS NOT NULL"));
  check('rollback_by_restore',
    rollbackStock === marker && rollbackMigrations === prevMigrations.length,
    `stock=${rollbackStock} migrations=${rollbackMigrations}`);

  console.log(JSON.stringify({ ok: true, results }, null, 2));
} finally {
  for (const name of [PREV, FRESH, ROLLBACK]) {
    await dropDb(name).catch(() => undefined);
  }
  fs.rmSync(work, { recursive: true, force: true });
}
