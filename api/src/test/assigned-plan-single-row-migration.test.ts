// #4734: migration 594 folds an assignment into its plan and leaves one table. The shared test
// database is already past it, so it runs here on a schema of its own, built as it was before.
import knexFactory, { type Knex } from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration = require('../infra/migrations/594_single_assigned_training_plan.js');

const SCHEMA = `mig594_${process.pid}_${Date.now()}`;
let admin: Knex;
let knex: Knex;

const connect = (database?: string) => {
  const [host, port] = String(process.env.CORDEL_FITNESS_DB_HOST).split(':');
  return knexFactory({
    client: 'mysql2',
    connection: {
      host, port: Number(port ?? 3306), database, dateStrings: true,
      user: process.env.CORDEL_FITNESS_DB_USER, password: process.env.CORDEL_FITNESS_DB_PASSWORD,
    },
    pool: { min: 0, max: 3 },
  });
};

const LEGACY_SCHEMA = [
  'CREATE TABLE gyms (id CHAR(36) PRIMARY KEY)',
  `CREATE TABLE members (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, gym_id CHAR(36) NOT NULL, member_training_plan_id INT UNSIGNED NULL)`,
  `CREATE TABLE training_plans (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, gym_id CHAR(36) NOT NULL, member_id INT UNSIGNED NOT NULL, template_id INT UNSIGNED NULL,
    name VARCHAR(200) NOT NULL, description TEXT, member_notes TEXT, status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, modified_at DATETIME NULL, deleted_at DATETIME NULL,
    start_date DATE NOT NULL, end_date DATE NULL, created_by VARCHAR(255) NULL,
    deleted_by VARCHAR(255) NULL, assigned_by_membership_id INT UNSIGNED NULL, draft_of_plan_id INT UNSIGNED NULL,
    KEY training_plans_gym_member_index (gym_id, member_id),
    CONSTRAINT fk_tp_draft_of FOREIGN KEY (draft_of_plan_id) REFERENCES training_plans (id) ON DELETE SET NULL,
    CONSTRAINT training_plans_status_check CHECK (status IN ('draft','active','expired','completed','deleted')))`,
  `CREATE TABLE member_training_plans (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, gym_id CHAR(36) NOT NULL, member_id INT UNSIGNED NOT NULL,
    training_plan_id INT UNSIGNED NOT NULL, template_id INT UNSIGNED NULL, name VARCHAR(200) NULL, description TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'active', start_date DATE NULL, end_date DATE NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, created_by VARCHAR(255) NULL,
    assigned_by_membership_id INT UNSIGNED NULL, KEY mtp_gym_member_index (gym_id, member_id),
    CONSTRAINT mtp_plan_fk FOREIGN KEY (training_plan_id) REFERENCES training_plans (id) ON DELETE RESTRICT,
    CONSTRAINT mtp_status_check CHECK (status IN ('active','completed','cancelled')))`,
  `ALTER TABLE members ADD CONSTRAINT members_member_training_plan_id_foreign
    FOREIGN KEY (member_training_plan_id) REFERENCES member_training_plans (id) ON DELETE SET NULL`,
  `CREATE TABLE workouts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, training_plan_id INT UNSIGNED NOT NULL, name VARCHAR(200),
    CONSTRAINT workouts_plan_fk FOREIGN KEY (training_plan_id) REFERENCES training_plans (id) ON DELETE CASCADE)`,
  `CREATE TABLE audit_logs (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, gym_id CHAR(36), entity_type VARCHAR(60) NOT NULL, entity_id VARCHAR(64))`,
];

const ids: Record<string, number> = {};
const assignments: Record<string, number> = {};
let memberId: number;

async function plan(
  key: string, status: string, dates: { start?: string; end?: string | null; modified?: string | null } = {},
  assigned: Array<{ status: string; name?: string | null; start?: string | null; end?: string | null }> = [],
) {
  const [id] = await knex('training_plans').insert({
    gym_id: 'g', member_id: memberId, name: `Plan ${key}`, status, start_date: dates.start ?? '2026-01-10',
    end_date: dates.end ?? null, created_at: '2026-01-10 08:00:00', modified_at: dates.modified ?? null, created_by: 'Oscar',
  });
  ids[key] = id;
  await knex('workouts').insert({ training_plan_id: id, name: `Workout ${key}` });
  for (const a of assigned) {
    [assignments[key]] = await knex('member_training_plans').insert({
      gym_id: 'g', member_id: memberId, training_plan_id: id, status: a.status, name: a.name === undefined ? `Plan ${key}` : a.name,
      start_date: a.start === undefined ? '2026-01-10' : a.start, end_date: a.end ?? null, created_at: '2026-01-10 08:00:00',
    });
  }
}

const row = async (key: string) => {
  const r = await knex('member_training_plans').where({ id: ids[key] }).first();
  return { name: r.name, status: r.status, start: r.start_date, end: r.end_date };
};
const tables = async () => (await knex.raw('SHOW TABLES'))[0].map((r: any) => Object.values(r)[0]);

beforeAll(async () => {
  admin = connect();
  await admin.raw(`CREATE DATABASE ${SCHEMA}`);
  knex = connect(SCHEMA);
  for (const sql of LEGACY_SCHEMA) await knex.raw(sql);
  [memberId] = await knex('members').insert({ gym_id: 'g' });

  // Two Drafts first, so a plan's id and its assignment's never coincide.
  await plan('draft', 'draft');
  await plan('draftCompleted', 'completed', { end: '2026-02-01' });
  await plan('active', 'active', {}, [{ status: 'active', end: '2099-12-31' }]);
  await plan('pastEnd', 'active', {}, [{ status: 'active', end: '2026-03-01' }]);
  await plan('movedStart', 'active', { start: '2026-06-01' }, [{ status: 'cancelled', end: '2026-05-01' }]);
  await plan('renamed', 'active', {}, [{ status: 'active', name: 'Older name' }]);
  await plan('unnamed', 'active', {}, [{ status: 'active', name: null, start: null }]);
  await plan('cancelled', 'active', { end: '2099-12-31' }, [{ status: 'cancelled', end: '2026-03-01' }]);
  await plan('completedOnPlan', 'completed', { end: '2026-04-01' }, [{ status: 'active' }]);
  await plan('expired', 'expired', { modified: '2026-05-05 10:00:00' }, [{ status: 'active' }]);
  await plan('deleted', 'deleted', {}, [{ status: 'active' }]);
  await plan('neverAssigned', 'active');
  await plan('twice', 'active', {}, [
    { status: 'active', name: 'First time', start: '2026-01-10', end: null }, { status: 'active', start: '2026-02-10' },
  ]);
  await plan('version', 'draft');
  await knex('training_plans').where({ id: ids.version }).update({ draft_of_plan_id: ids.active });

  await knex('members').where({ id: memberId }).update({ member_training_plan_id: assignments.active });
  await knex('audit_logs').insert([
    { gym_id: 'g', entity_type: 'member_training_plan', entity_id: String(assignments.active) },
    { gym_id: 'g', entity_type: 'member_training_plan', entity_id: String(assignments.cancelled) },
    { gym_id: 'g', entity_type: 'training_plan', entity_id: String(ids.active) },
    { gym_id: 'g', entity_type: 'member_training_plan', entity_id: 'undefined' },
  ]);
}, 60000);

afterAll(async () => {
  await knex?.destroy();
  await admin.raw(`DROP DATABASE IF EXISTS ${SCHEMA}`);
  await admin.destroy();
});

describe('migration 594', () => {
  /** A run whose first statement matching `stop` fails, inside the data transaction or outside it. */
  const stoppedAt = (stop: RegExp) => {
    const wrap = (target: any): any => new Proxy(target, {
      get: (t, prop) => {
        if (prop === 'raw') return (sql: string, ...rest: any[]) => (stop.test(sql) ? Promise.reject(new Error('stopped')) : t.raw(sql, ...rest));
        if (prop === 'transaction') return (fn: any) => t.transaction((trx: any) => fn(wrap(trx)));
        return typeof t[prop] === 'function' ? t[prop].bind(t) : t[prop];
      },
    });
    return migration.up(wrap(knex));
  };

  it('resumes from a stop at any stage, folding exactly once', async () => {
    expect(assignments.active).not.toBe(ids.active);
    await expect(stoppedAt(/^RENAME TABLE/)).rejects.toThrow('stopped');
    expect(await tables()).toContain('training_plans');
    // Stopped half way through the data: rolled back, and the old code has no table left to write to.
    await expect(stoppedAt(/UPDATE audit_logs/)).rejects.toThrow('stopped');
    expect(await tables()).not.toContain('training_plans');
    expect((await row('cancelled')).status).toBe('active');
    await expect(stoppedAt(/^DROP TABLE member_training_plans_retired/)).rejects.toThrow('stopped');
    expect((await row('cancelled')).status).toBe('cancelled');
    await migration.up(knex);
    await migration.up(knex); // and a finished one is a no-op
    const left = await tables();
    expect(left).toContain('member_training_plans');
    expect(left.filter((t: string) => t === 'training_plans' || t.includes('594'))).toEqual([]);
  }, 60000);

  it('keeps every plan under its id, with its workouts and its open version Draft', async () => {
    for (const [key, id] of Object.entries(ids)) {
      expect(await knex('workouts').where({ training_plan_id: id }).pluck('name')).toEqual([`Workout ${key}`]);
      expect(await knex('member_training_plans').where({ id }).first()).toMatchObject({ created_by: 'Oscar', member_id: memberId });
    }
    expect((await knex('member_training_plans').where({ id: ids.version }).first()).draft_of_plan_id).toBe(ids.active);
  });

  it('is in force only where plan and assignment both were, with one set of dates', async () => {
    expect(await row('active')).toEqual({ name: 'Plan active', status: 'active', start: '2026-01-10', end: '2099-12-31' });
    expect(await row('cancelled')).toMatchObject({ status: 'cancelled', end: '2026-03-01' });
    expect(await row('pastEnd')).toMatchObject({ status: 'active', end: null }); // the member still sees it
    expect(await row('movedStart')).toMatchObject({ status: 'cancelled', start: '2026-06-01', end: '2026-06-01' });
    expect(await row('completedOnPlan')).toMatchObject({ status: 'completed', end: '2026-04-01' });
    expect(await row('expired')).toMatchObject({ status: 'expired', end: '2026-05-05' }); // the day it was last modified
    expect(await row('deleted')).toMatchObject({ status: 'deleted' });
  });

  it('keeps the plan name, which every edit wrote, over an older or missing assignment name', async () => {
    expect((await row('renamed')).name).toBe('Plan renamed');
    expect(await row('unnamed')).toEqual({ name: 'Plan unnamed', status: 'active', start: '2026-01-10', end: null });
  });

  it('leaves a plan that was never assigned as a Draft', async () => {
    for (const key of ['draft', 'draftCompleted', 'neverAssigned', 'version']) {
      expect(await row(key)).toMatchObject({ status: 'draft', end: null });
    }
  });

  it('keeps an older assignment of the same plan as history', async () => {
    expect(await row('twice')).toMatchObject({ status: 'active' });
    const older = await knex('member_training_plans').where({ name: 'First time' });
    expect(older).toHaveLength(1);
    expect(older[0]).toMatchObject({ status: 'completed', start_date: '2026-01-10', end_date: '2026-01-10' });
  });

  it('re-points what named an assignment id: the member and the audit rows', async () => {
    expect((await knex('members').where({ id: memberId }).first()).member_training_plan_id).toBe(ids.active);
    expect(await knex('audit_logs').orderBy('id').pluck('entity_id')).toEqual([...[ids.active, ids.cancelled, ids.active].map(String), 'undefined']);
  });

  it('leaves the foreign keys and the status CHECK on the one table', async () => {
    await expect(knex('workouts').insert({ training_plan_id: 999999, name: 'x' })).rejects.toThrow(/foreign key/i);
    await expect(knex('members').where({ id: memberId }).update({ member_training_plan_id: 999999 })).rejects.toThrow(/foreign key/i);
    await expect(knex('member_training_plans').where({ id: ids.active }).update({ status: 'paused' })).rejects.toThrow(/chk_member_training_plans_status/);
  });
});
