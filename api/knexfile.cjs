require('dotenv').config();

// DATABASE_URL locally; on the VPS the URL is built from the four deploy
// secrets (#3723, migrationDatabaseUrl.cjs).
const { migrationConnection } = require('./migrationDatabaseUrl.cjs');

/** @type {import('knex').Knex.Config} */
module.exports = {
  client: 'mysql2',
  connection: migrationConnection(process.env),
  pool: { min: 0, max: 5 },
  migrations: {
    directory: './src/infra/migrations',
    tableName: 'knex_migrations',
  },
};
