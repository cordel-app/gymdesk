import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #3723: the migrations' DDL connection is built from four deploy secrets,
// never from a separately maintained DATABASE_URL_MIGRATIONS secret.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  buildMigrationDatabaseUrl,
  migrationConnection,
  redactMigrationSecrets,
} = require('../../migrationDatabaseUrl.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const parseConnection = require('knex/lib/knex-builder/internal/parse-connection');

const REPO = join(__dirname, '..', '..', '..');

const env = (overrides: Record<string, string | undefined> = {}) => ({
  CORDEL_FITNESS_DB_HOST: 'db.internal:3307',
  CORDEL_FITNESS_DB_NAME: 'fitness',
  CORDEL_FITNESS_DB_DEPLOY_USER: 'fitness_deploy',
  CORDEL_FITNESS_DB_DEPLOY_PASSWORD: 'p@ss:w/rd?#%& é',
  ...overrides,
});

describe('buildMigrationDatabaseUrl', () => {
  it('round-trips special characters through the parser knex uses', () => {
    const url = buildMigrationDatabaseUrl(env({ CORDEL_FITNESS_DB_DEPLOY_USER: 'us:er@x' }));
    const { connection } = parseConnection(url);
    expect(connection).toMatchObject({
      host: 'db.internal',
      port: '3307',
      database: 'fitness',
      user: 'us:er@x',
      password: 'p@ss:w/rd?#%& é',
    });
  });

  it('leaves the port to the driver default when the host names none', () => {
    const { connection } = parseConnection(buildMigrationDatabaseUrl(env({ CORDEL_FITNESS_DB_HOST: '10.0.0.5' })));
    expect(connection.host).toBe('10.0.0.5');
    expect(connection.port).toBeUndefined();
  });

  it('names every missing variable and none of the values', () => {
    expect(() =>
      buildMigrationDatabaseUrl(env({ CORDEL_FITNESS_DB_NAME: '', CORDEL_FITNESS_DB_DEPLOY_PASSWORD: undefined })),
    ).toThrow('CORDEL_FITNESS_DB_NAME, CORDEL_FITNESS_DB_DEPLOY_PASSWORD');
  });

  it.each(['mysql://db', 'db/x', 'user@db', 'db:0', 'db:70000', 'db :3306', 'db:abc'])(
    'refuses the host %j',
    (host) => {
      expect(() => buildMigrationDatabaseUrl(env({ CORDEL_FITNESS_DB_HOST: host }))).toThrow(/CORDEL_FITNESS_DB_HOST/);
    },
  );

  it('refuses a database name knex would not decode', () => {
    expect(() => buildMigrationDatabaseUrl(env({ CORDEL_FITNESS_DB_NAME: 'fit/ness' }))).toThrow(
      /CORDEL_FITNESS_DB_NAME/,
    );
  });

  it('never puts a value in an error message', () => {
    try {
      buildMigrationDatabaseUrl(env({ CORDEL_FITNESS_DB_HOST: 'bad host' }));
    } catch (err) {
      expect(String(err)).not.toContain('bad host');
      expect(String(err)).not.toContain('fitness_deploy');
    }
  });
});

describe('migrationConnection', () => {
  it('uses an explicit DATABASE_URL (local development)', () => {
    expect(migrationConnection({ ...env(), DATABASE_URL: 'mysql://root:x@localhost:3306/fitness' })).toBe(
      'mysql://root:x@localhost:3306/fitness',
    );
  });

  it('builds the URL from the deploy variables otherwise', () => {
    expect(migrationConnection(env())).toBe(buildMigrationDatabaseUrl(env()));
  });
});

describe('redactMigrationSecrets', () => {
  it('removes the URL, the user and the password, raw and encoded', () => {
    const e = env();
    const url = buildMigrationDatabaseUrl(e);
    const text = `connect ${url} as fitness_deploy using p@ss:w/rd?#%& é or ${encodeURIComponent('p@ss:w/rd?#%& é')}`;
    const out = redactMigrationSecrets(text, e);
    expect(out).not.toContain('fitness_deploy');
    expect(out).not.toContain('p@ss');
    expect(out).not.toContain(encodeURIComponent('p@ss:w/rd?#%& é'));
    expect(out).toContain('[REDACTED]');
  });
});

describe('DATABASE_URL_MIGRATIONS is retired', () => {
  it('no workflow, script or Dockerfile reads it', () => {
    const files = [
      ...readdirSync(join(REPO, '.github', 'workflows')).map((f) => join(REPO, '.github', 'workflows', f)),
      ...readdirSync(join(REPO, '.github', 'scripts')).map((f) => join(REPO, '.github', 'scripts', f)),
      join(REPO, 'api', 'Dockerfile'),
      join(REPO, 'api', 'knexfile.cjs'),
      join(REPO, 'api', '.env.example'),
    ];
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('DATABASE_URL_MIGRATIONS'));
    expect(offenders).toEqual([]);
  });

  it('the migration step and the DDL smoke test pass the four deploy variables', () => {
    for (const wf of ['deploy.yml', 'runner-smoke.yml']) {
      const text = readFileSync(join(REPO, '.github', 'workflows', wf), 'utf8');
      for (const v of [
        'CORDEL_FITNESS_DB_HOST',
        'CORDEL_FITNESS_DB_NAME',
        'CORDEL_FITNESS_DB_DEPLOY_USER',
        'CORDEL_FITNESS_DB_DEPLOY_PASSWORD',
      ]) {
        expect(text, `${wf} ${v}`).toContain(`-e ${v}`);
      }
    }
  });

  it('the image carries the URL builder and the smoke script beside knexfile.cjs', () => {
    const dockerfile = readFileSync(join(REPO, 'api', 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('api/migrationDatabaseUrl.cjs');
    expect(dockerfile).toContain('api/migrationDdlSmoke.cjs');
  });
});
