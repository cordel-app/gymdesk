// Live DDL smoke test of the migrations connection (#3723).
//
// Run from the API image on the database host's network path, exactly as the
// migrations run (`.github/workflows/runner-smoke.yml`, input `ddl_smoke`):
//
//   podman run --rm -e CORDEL_FITNESS_DB_HOST -e CORDEL_FITNESS_DB_NAME \
//     -e CORDEL_FITNESS_DB_DEPLOY_USER -e CORDEL_FITNESS_DB_DEPLOY_PASSWORD \
//     <image> node migrationDdlSmoke.cjs
//
// It connects through `knexfile.cjs` (so through the very URL the migrations
// use), refuses to touch an existing `T1`, creates `T1`, checks it, drops it
// and checks it is gone. A `T1` this run created is dropped on any failure.
// Every line it prints has passed through `redactMigrationSecrets()`.

const knexFactory = require('knex');
const config = require('./knexfile.cjs');
const { redactMigrationSecrets } = require('./migrationDatabaseUrl.cjs');

const TABLE = 'T1';

function log(message) {
  console.log(redactMigrationSecrets(message, process.env));
}

async function tableExists(knex) {
  // Asked of information_schema in the connected database, so a `t1` in
  // another schema is not mistaken for this one.
  const [rows] = await knex.raw(
    'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
    [TABLE],
  );
  return Number(rows[0].n) > 0;
}

async function main() {
  const knex = knexFactory(config);
  let step = 'connect';
  let created = false;
  try {
    await knex.raw('SELECT 1');
    const [[who]] = await knex.raw('SELECT DATABASE() AS db, @@hostname AS server, VERSION() AS version');
    log(`Step connect: ok (database ${who.db}, server ${who.server}, MySQL ${who.version})`);

    step = 'check T1 absent';
    if (await tableExists(knex)) {
      log('Step check T1 absent: FAILED, a table named T1 already exists. It was not modified; the test stops here.');
      process.exitCode = 2;
      return;
    }
    log('Step check T1 absent: ok');

    step = 'create T1';
    await knex.schema.createTable(TABLE, (t) => {
      t.increments('id').primary();
      t.string('note', 32).notNullable();
    });
    created = true;
    log('Step create T1: ok');

    step = 'verify T1';
    if (!(await tableExists(knex))) throw new Error('T1 is not listed in information_schema after CREATE TABLE');
    await knex(TABLE).insert({ note: 'smoke' });
    const rows = await knex(TABLE).select('note');
    if (rows.length !== 1 || rows[0].note !== 'smoke') throw new Error('T1 did not read back the row written to it');
    log('Step verify T1: ok (listed, writable and readable)');

    step = 'drop T1';
    await knex.schema.dropTable(TABLE);
    created = false;
    log('Step drop T1: ok');

    step = 'verify T1 removed';
    if (await tableExists(knex)) throw new Error('T1 is still listed in information_schema after DROP TABLE');
    log('Step verify T1 removed: ok');
    log('DDL smoke test passed.');
  } catch (err) {
    process.exitCode = 1;
    log(`Step ${step}: FAILED`);
    log(err && err.stack ? err.stack : String(err));
    for (const key of ['code', 'errno', 'sqlState', 'sqlMessage']) {
      if (err && err[key] !== undefined) log(`  ${key}: ${err[key]}`);
    }
    if (created) {
      try {
        await knex.schema.dropTableIfExists(TABLE);
        log('Cleanup: T1 dropped.');
      } catch (cleanupErr) {
        log('Cleanup: dropping T1 FAILED, drop it by hand.');
        log(cleanupErr && cleanupErr.stack ? cleanupErr.stack : String(cleanupErr));
      }
    }
  } finally {
    await knex.destroy();
  }
}

main().catch((err) => {
  process.exitCode = 1;
  log(err && err.stack ? err.stack : String(err));
});
