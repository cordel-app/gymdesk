// #3960 stage 4 — the Assigned Plan card's two projections (Billing – Plan Simulation and the
// Membership Fee Simulation) start at the contract's own start while its first payment is still
// owed, and at today once it runs. Integration: the real routes over real rows.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment,
  createTestGym, createTestMembership, request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let gymId: string;
let otherGymId: string;
let planId: number;

const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function createMember(name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `icf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`],
  );
  return Number(insertId);
}

const draft = async (name: string, startsAt: string) => createTestDraftAssignment(
  gymId, await createMember(name), planId,
  { startsAt, config: { membership_fee_price: 100, recurring_billing_interval: 1, recurring_billing_unit: 'month' } },
);

beforeAll(async () => {
  gymId = await createTestGym('Initial Cash Flow Gym');
  otherGymId = await createTestGym('Initial Cash Flow Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, 'ICF Plan', 'active', 'staff_only')`,
    [gymId],
  );
  planId = Number(insertId);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`,
    [gymId, planId],
  );
});

describe('an unpaid plan whose start date is behind today', () => {
  it('plots its initial charge on the start date, in the card and on both refetch routes', async () => {
    const startsAt = daysAgo(3);
    const umId = await draft('ICF Unpaid', startsAt);

    const detail = await auth(request.get(`/user-memberships/${umId}`));
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('in_cart');
    const sim = detail.body.billing_event_simulation;
    expect(sim.available).toBe(true);
    expect(sim.dates[0].date).toBe(startsAt);
    expect(sim.dates[0].total).toBeGreaterThan(0);
    expect(detail.body.example_timeline.periods[0].startsOn).toBe(startsAt);

    const forecast = await auth(request.get(`/user-memberships/${umId}/billing-event-simulation`));
    expect(forecast.status).toBe(200);
    expect(forecast.body.dates.map((d: any) => [d.date, d.total])).toEqual(sim.dates.map((d: any) => [d.date, d.total]));

    const timeline = await auth(request.get(`/user-memberships/${umId}/example-timeline`));
    expect(timeline.status).toBe(200);
    expect(timeline.body.periods[0].startsOn).toBe(startsAt);
  });

  it('once the plan runs, the projection starts today: the first charge is the ledger\'s', async () => {
    const startsAt = daysAgo(3);
    const umId = await draft('ICF Running', startsAt);
    await activateTestAssignment(gymId, umId);

    const detail = await auth(request.get(`/user-memberships/${umId}`));
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('active');
    const dates: string[] = (detail.body.billing_event_simulation.dates ?? []).map((d: any) => d.date);
    expect(dates.every((date) => date >= today)).toBe(true);
    expect(dates).not.toContain(startsAt);
  });
});

describe('an unpaid plan starting today', () => {
  it('is projected from today as before', async () => {
    const umId = await draft('ICF Today', today);
    const detail = await auth(request.get(`/user-memberships/${umId}`));
    expect(detail.body.billing_event_simulation.dates[0].date).toBe(today);
  });
});

describe('tenant isolation and auth', () => {
  it('another gym cannot read the projections', async () => {
    const umId = await draft('ICF Isolated', daysAgo(2));
    expect((await auth(request.get(`/user-memberships/${umId}/billing-event-simulation`), otherGymId)).status).toBe(404);
    expect((await auth(request.get(`/user-memberships/${umId}/example-timeline`), otherGymId)).status).toBe(404);
  });

  it('an unauthenticated request is refused', async () => {
    const umId = await draft('ICF Anonymous', daysAgo(2));
    expect((await request.get(`/user-memberships/${umId}/billing-event-simulation`).set('x-gym-id', gymId)).status).toBe(401);
  });
});
