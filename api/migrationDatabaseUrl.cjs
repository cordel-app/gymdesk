// The DDL connection Knex migrations use (#3723).
//
// The deploy job and the runner smoke check build it from four GitHub
// secrets — CORDEL_FITNESS_DB_HOST, CORDEL_FITNESS_DB_NAME,
// CORDEL_FITNESS_DB_DEPLOY_USER and CORDEL_FITNESS_DB_DEPLOY_PASSWORD —
// rather than from a separately maintained DATABASE_URL_MIGRATIONS secret.
// This is the one place that URL is spelled: `knexfile.cjs` asks it for the
// connection, and `migrationDdlSmoke.cjs` connects through `knexfile.cjs`.
//
// Plain CommonJS beside `knexfile.cjs` on purpose: the runtime image carries
// `dist/` and the migrations but not `src/`, and `knexfile.cjs` is read before
// anything is compiled when a developer runs `npm run db:migrate`.
//
// Nothing here logs. An error names the variable that is wrong, never its
// value, so a thrown message can be printed as it is.

const DEPLOY_VARIABLES = [
  'CORDEL_FITNESS_DB_HOST',
  'CORDEL_FITNESS_DB_NAME',
  'CORDEL_FITNESS_DB_DEPLOY_USER',
  'CORDEL_FITNESS_DB_DEPLOY_PASSWORD',
];

// A host name or an IPv4 address, optionally `:port` — the same shape
// `src/infra/db.ts` reads CORDEL_FITNESS_DB_HOST in. Anything else (a scheme,
// a path, credentials, whitespace) would change what the URL means.
const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::(\d{1,5}))?$/;

// knex does not percent-decode the path, so the database name is restricted to
// the characters MySQL accepts unquoted rather than encoded.
const DATABASE_PATTERN = /^[A-Za-z0-9_$]+$/;

/**
 * Build `mysql://<user>:<password>@<host>[:port]/<database>` from the four
 * deploy variables. User and password are percent-encoded byte for byte
 * (knex decodes them with decodeURIComponent), so any character is safe.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
function buildMigrationDatabaseUrl(env) {
  const missing = DEPLOY_VARIABLES.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Migration database variables are missing: ${missing.join(', ')}`);
  }
  const host = env.CORDEL_FITNESS_DB_HOST.trim();
  const match = HOST_PATTERN.exec(host);
  if (!match) {
    throw new Error('CORDEL_FITNESS_DB_HOST must be "host" or "host:port"');
  }
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (port < 1 || port > 65535) {
      throw new Error('CORDEL_FITNESS_DB_HOST has a port outside 1..65535');
    }
  }
  const database = env.CORDEL_FITNESS_DB_NAME.trim();
  if (!DATABASE_PATTERN.test(database)) {
    throw new Error('CORDEL_FITNESS_DB_NAME may contain only letters, digits, _ and $');
  }
  const user = encodeURIComponent(env.CORDEL_FITNESS_DB_DEPLOY_USER);
  const password = encodeURIComponent(env.CORDEL_FITNESS_DB_DEPLOY_PASSWORD);
  return `mysql://${user}:${password}@${host}/${database}`;
}

/**
 * The connection `knexfile.cjs` hands Knex: an explicit DATABASE_URL (local
 * development, `api/.env`), otherwise the URL built from the deploy variables.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
function migrationConnection(env) {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  return buildMigrationDatabaseUrl(env);
}

/**
 * Replace every credential-bearing value in `text` with `[REDACTED]`: the
 * built URL, the user and password as given and as encoded. Used before a
 * diagnostic is printed, so a driver message quoting the connection or the
 * user cannot leak it.
 *
 * @param {string} text
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
function redactMigrationSecrets(text, env) {
  const secrets = new Set();
  for (const name of ['CORDEL_FITNESS_DB_DEPLOY_USER', 'CORDEL_FITNESS_DB_DEPLOY_PASSWORD', 'DATABASE_URL']) {
    const value = env[name];
    if (value) {
      secrets.add(value);
      secrets.add(encodeURIComponent(value));
    }
  }
  try {
    secrets.add(buildMigrationDatabaseUrl(env));
  } catch {
    // Nothing built, nothing to redact.
  }
  let out = String(text);
  // Longest first, so the URL goes before the user it contains.
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

module.exports = {
  DEPLOY_VARIABLES,
  buildMigrationDatabaseUrl,
  migrationConnection,
  redactMigrationSecrets,
};
