require('dotenv').config();

// DATABASE_URL locally; on the VPS the URL is built from the four deploy
// secrets (#3723, migrationDatabaseUrl.cjs).
const { migrationConnection } = require('./migrationDatabaseUrl.cjs');

const url = migrationConnection(process.env);

/** @type {import('knex').Knex.Config} */
module.exports = {
  client: 'mysql2',
  // Same option, for the same reason, as the pool in src/infra/db.ts.
  connection: `${url}${url.includes('?') ? '&' : '?'}allowPublicKeyRetrieval=true`,
  pool: { min: 0, max: 5 },
  migrations: {
    directory: './src/infra/migrations',
    tableName: 'knex_migrations',
  },
};
