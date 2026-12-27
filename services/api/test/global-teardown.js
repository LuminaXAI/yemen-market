/** حذف قواعد الاختبار المستنسخة والقالب بعد انتهاء المجموعة. */
const { Client } = require('pg');
const { withDatabase, baseUrls, assertTestDatabase } = require('./test-db-env');

module.exports = async () => {
  const { direct } = baseUrls();
  const admin = new Client({ connectionString: withDatabase(direct, 'postgres') });
  await admin.connect();
  try {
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
  } finally {
    await admin.end();
  }
};
