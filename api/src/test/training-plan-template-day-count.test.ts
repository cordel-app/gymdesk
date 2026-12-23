// #4728 — a Training Plan Template's day count is read from its workouts, in the gym's
// templates and in Cordel's Base ones, and is never entered.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// A platform superadmin only while `superadmin.on`: the Base routes need one, the gym's do not.
const superadmin = vi.hoisted(() => ({ on: false }));
vi.mock('@clerk/backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clerk/backend')>()),
  verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
  createClerkClient: vi.fn(() => ({
    users: {
      getUser: vi.fn().mockImplementation(async () => ({
        publicMetadata: superadmin.on ? { platform_role: 'superadmin' } : {}, fullName: 'Test User', firstName: 'Test', lastName: 'User',
      })),
      getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
    },
  })),
}));

const stamp = Date.now();
let gymId: string;
let gymWorkoutId: number;
let baseWorkoutId: number;
const baseTemplateIds: number[] = [];

beforeAll(async () => {
  gymId = await createTestGym('TPT Day Count Gym');
  await createTestMembership(gymId, 'admin');
  gymWorkoutId = (await db.query('INSERT INTO workout_templates (gym_id, name) VALUES (?, ?)', [gymId, `Day Count Workout ${stamp}`])).insertId;
  baseWorkoutId = (await db.query('INSERT INTO workout_templates (gym_id, name) VALUES (NULL, ?)', [`Day Count Base Workout ${stamp}`])).insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  for (const id of baseTemplateIds) {
    await db.query('DELETE FROM training_plan_template_workouts WHERE training_plan_template_id = ?', [id]);
    await db.query('DELETE FROM training_plan_templates WHERE id = ?', [id]);
  }
  await db.query('DELETE FROM workout_templates WHERE id = ?', [baseWorkoutId]);
  await db.end();
});

const flows = [
  { name: 'a gym template', base: false, url: '/training-plan-templates' },
  { name: 'a Base template', base: true, url: '/platform/training-plan-templates' },
];

describe.each(flows)('the day count of $name', ({ base, url }) => {
  const headers = () => ({ Authorization: TEST_AUTH_HEADER, ...(base ? {} : { 'x-gym-id': gymId }) });
  const name = `Day Count ${base ? 'Base' : 'Gym'} ${stamp}`;
  let id: number;

  /** The count as the list, the detail and the workout tree report it: always one answer. */
  async function count(): Promise<number> {
    const list = await request.get(`${url}?name=${encodeURIComponent(name)}`).set(headers()).expect(200);
    const detail = await request.get(`${url}/${id}`).set(headers()).expect(200);
    const tree = await request.get(`${url}/${id}/hierarchy`).set(headers()).expect(200);
    const listed = list.body.items.find((t: any) => t.id === id).num_days;
    expect([detail.body.num_days, tree.body.num_days]).toEqual([listed, listed]);
    return listed;
  }
  const add = async (day: object): Promise<number> => (await request.post(`${url}/${id}/workouts`).set(headers())
    .send({ workout_template_id: base ? baseWorkoutId : gymWorkoutId, ...day }).expect(201)).body.id;
  const remove = (link: number) => request.delete(`${url}/${id}/workouts/${link}`).set(headers()).expect(204);

  beforeAll(() => { superadmin.on = base; });
  afterAll(() => { superadmin.on = false; });

  it('is 0 on a new template, and a count sent by an older client is not kept', async () => {
    const res = await request.post(url).set(headers()).send({ name, num_days: 5 }).expect(201);
    id = res.body.id;
    if (base) baseTemplateIds.push(id);
    expect(res.body.num_days).toBe(0);
    const put = await request.put(`${url}/${id}`).set(headers()).send({ description: 'x', num_days: 6 }).expect(200);
    expect(put.body).toMatchObject({ description: 'x', num_days: 0 });
    expect(await count()).toBe(0);
  });

  it('follows each workout added, moved and removed', async () => {
    const monday = await add({ scheduled_weekday: 0 });
    const secondMonday = await add({ scheduled_weekday: 0 });
    expect(await count()).toBe(1);
    const day3 = await add({ numbered_day: 3 });
    expect(await count()).toBe(2);
    await request.put(`${url}/${id}/workouts/${secondMonday}`).set(headers()).send({ scheduled_weekday: 4 }).expect(200);
    expect(await count()).toBe(3);
    await remove(day3);
    expect(await count()).toBe(2);
    await remove(monday);
    await remove(secondMonday);
    expect(await count()).toBe(0);
  });

  it('is 7 with a workout on All Days, and never more than 7', async () => {
    const allDays = await add({ scheduled_weekday: null });
    expect(await count()).toBe(7);
    await add({ scheduled_weekday: 2 });
    expect(await count()).toBe(7);
    await remove(allDays);
    expect(await count()).toBe(1);
    for (let numbered_day = 1; numbered_day <= 7; numbered_day++) await add({ numbered_day });
    expect(await count()).toBe(7);
  });

  it('leaves the workouts and their days alone when the template is edited', async () => {
    const before = await request.get(`${url}/${id}/workouts`).set(headers()).expect(200);
    await request.put(`${url}/${id}`).set(headers()).send({ description: 'edited', status: 'draft' }).expect(200);
    const after = await request.get(`${url}/${id}/workouts`).set(headers()).expect(200);
    expect(after.body).toEqual(before.body);
    expect(after.body).toHaveLength(8);
  });

  it.runIf(!base)('is the copy\'s own when a gym template is duplicated', async () => {
    const dup = await request.post(`${url}/${id}/duplicate`).set(headers()).expect(201);
    expect(dup.body.num_days).toBe(7);
  });
});
