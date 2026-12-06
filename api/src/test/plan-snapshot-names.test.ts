// #3985 — a plan snapshot keeps the Membership Plan's Name and Description, in every language, as
// they were when it was frozen: editing the Plan afterwards renames no existing assignment, while a
// new assignment takes the Plan as it stands.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { copyPlanSnapshotToVersion } from '../api/plan-snapshot-add';
import { TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request } from './helpers';

const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
const h = () => ({ 'x-gym-id': gymId, Authorization: TEST_AUTH_HEADER });

async function newMember(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Snapshot Name Member', `${uniq('m')}@test.local`],
  );
  return Number(insertId);
}

async function anchorSnapshot(assignmentId: number) {
  const { rows } = await db.query<any>('SELECT * FROM plan_snapshots WHERE id = ?', [assignmentId]);
  return rows[0];
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Snapshot Names Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Plan snapshot names (#3985)', () => {
  it('freezes the name, description and translations, and a Plan edit moves none of them', async () => {
    const name = uniq('Unlimited');
    const created = await request.post('/membership-plans').set(h()).send({
      name, description: 'Train any day',
      translations: { es: { name: 'Ilimitado', description: 'Entrena cualquier día' } },
    });
    expect(created.status).toBe(201);
    const planId = Number(created.body.id);
    const memberId = await newMember();
    const assignmentId = await createTestDraftAssignment(gymId, memberId, planId);

    const snap = await anchorSnapshot(assignmentId);
    expect(snap.plan_name).toBe(name);
    expect(snap.plan_description).toBe('Train any day');
    const { rows: tr } = await db.query<any>(
      'SELECT locale, name, description FROM plan_snapshot_translations WHERE plan_snapshot_id = ?', [assignmentId]);
    expect(tr).toEqual([{ locale: 'es', name: 'Ilimitado', description: 'Entrena cualquier día' }]);

    // The Plan is renamed and retranslated after the snapshot was taken.
    const renamed = uniq('Renamed');
    const edit = await request.put(`/membership-plans/${planId}`).set(h()).send({
      name: renamed, description: 'Changed',
      translations: { es: { name: 'Renombrado', description: 'Cambiado' }, ca: { name: 'Reanomenat' } },
    });
    expect(edit.status).toBe(200);

    const es = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'es');
    expect(es.status).toBe(200);
    expect(es.body.plan_name).toBe('Ilimitado');
    const en = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'en');
    expect(en.body.plan_name).toBe(name);
    // A locale the snapshot never held falls back to the frozen base name, not the Plan's new one.
    const ca = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'ca');
    expect(ca.body.plan_name).toBe(name);

    const list = await request.get('/user-memberships').set(h()).set('x-locale', 'es').query({ member_id: memberId });
    expect(list.body.find((r: any) => Number(r.id) === assignmentId)?.plan_name).toBe('Ilimitado');

    const config = await request.get(`/user-memberships/member/${memberId}/configuration`).set(h()).set('x-locale', 'en');
    expect(config.status).toBe(200);
    expect(config.body.plans.find((p: any) => Number(p.id) === assignmentId)?.plan_name).toBe(name);

    // A new assignment takes the Plan as it stands now.
    const second = await createTestDraftAssignment(gymId, await newMember(), planId);
    const secondEs = await request.get(`/user-memberships/${second}`).set(h()).set('x-locale', 'es');
    expect(secondEs.body.plan_name).toBe('Renombrado');
    const secondCa = await request.get(`/user-memberships/${second}`).set(h()).set('x-locale', 'ca');
    expect(secondCa.body.plan_name).toBe('Reanomenat');
    expect((await anchorSnapshot(second)).plan_description).toBe('Changed');
  });

  it('keeps the frozen names on an activated plan and on a snapshot copy', async () => {
    const name = uniq('Morning');
    const created = await request.post('/membership-plans').set(h()).send({
      name, description: 'Before noon', translations: { ca: { name: 'Matins', description: 'Abans de migdia' } },
    });
    const planId = Number(created.body.id);
    const memberId = await newMember();
    const assignmentId = await createTestDraftAssignment(gymId, memberId, planId);
    await activateTestAssignment(gymId, assignmentId);
    await request.put(`/membership-plans/${planId}`).set(h()).send({ name: uniq('Later'), translations: { ca: { name: 'Després' } } });

    const ca = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'ca');
    expect(ca.status).toBe(200);
    expect(ca.body.plan_name).toBe('Matins');

    // A copy of the snapshot onto another version keeps its frozen text.
    const { rows: setRows } = await db.query<any>(
      `SELECT pp.product_set_id FROM product_set_plan_snapshots pp
         JOIN plan_snapshots s ON s.id = pp.plan_snapshot_id WHERE s.anchor_plan_snapshot_id = ? LIMIT 1`,
      [assignmentId]);
    const currentSnapshot = await db.query<any>(
      'SELECT MAX(id) AS id FROM plan_snapshots WHERE anchor_plan_snapshot_id = ?', [assignmentId]);
    const copyId = await db.transaction((tx) =>
      copyPlanSnapshotToVersion(tx, gymId, Number(currentSnapshot.rows[0].id), Number(setRows[0].product_set_id), { link: false }));
    const copy = await anchorSnapshot(copyId);
    expect(copy.plan_name).toBe(name);
    expect(copy.plan_description).toBe('Before noon');
    const { rows: tr } = await db.query<any>(
      'SELECT locale, name FROM plan_snapshot_translations WHERE plan_snapshot_id = ?', [copyId]);
    expect(tr).toEqual([{ locale: 'ca', name: 'Matins' }]);
  });

  it('reads a snapshot that froze no name through the live Plan, as before', async () => {
    const name = uniq('Legacy');
    const created = await request.post('/membership-plans').set(h()).send({ name, translations: { es: { name: 'Antiguo' } } });
    const assignmentId = await createTestDraftAssignment(gymId, await newMember(), Number(created.body.id));
    await db.query('UPDATE plan_snapshots SET plan_name = NULL, plan_description = NULL WHERE anchor_plan_snapshot_id = ?', [assignmentId]);
    await db.query('DELETE FROM plan_snapshot_translations WHERE plan_snapshot_id IN (SELECT id FROM (SELECT id FROM plan_snapshots WHERE anchor_plan_snapshot_id = ?) x)', [assignmentId]);

    const es = await request.get(`/user-memberships/${assignmentId}`).set(h()).set('x-locale', 'es');
    expect(es.body.plan_name).toBe('Antiguo');
  });
});
