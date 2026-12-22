// MySQL asks for its full password exchange only when it has no cached login for the user:
// after a server restart, a password change or FLUSH PRIVILEGES. A connection that fails
// there works every other day, so the exchange is forced here for both ways we connect.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const knexFactory = require('knex');

describe('connecting to a MySQL server that has just restarted', () => {
  beforeEach(async () => {
    await db.query('FLUSH PRIVILEGES');
  });

  afterAll(async () => {
    await db.end();
  });

  it('works for the API pool', async () => {
    vi.resetModules();
    const { db: fresh } = await import('../infra/db');
    expect((await fresh.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
    await fresh.end();
  });

  it('works for the migrations connection', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const knex = knexFactory(require('../../knexfile.cjs'));
    const [rows] = await knex.raw('SELECT 1 AS ok');
    await knex.destroy();
    expect(rows[0].ok).toBe(1);
  });
});
