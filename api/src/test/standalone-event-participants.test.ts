// #4576 — staff assign members to a standalone Calendar Event (no Activity)
// through the same flow an Activity occurrence uses: `POST /bookings` (the
// Admin's `+ Add member`), `GET /bookings?session_id=` and `DELETE
// /bookings/:id`. The event's own capacity and Waitlist decide, never an
// Activity's; a member's own booking keeps #4496's rule.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// Impersonating a member (the member-side contrast) needs a superadmin caller.
vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({ publicMetadata: { platform_role: 'superadmin' }, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin' }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
let gymId: string;
let otherGymId: string;

const staff = (gid = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });
const asMember = (memberId: number) => ({ Authorization: TEST_AUTH_HEADER, 'x-impersonate-as': `member:${memberId}`, 'x-gym-id': gymId });

/** A gym-local wall time `days` ahead, as the Admin's form sends it. */
function wall(days: number, hour: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hour)}:00`;
}

async function member(name: string, gid = gymId): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gid, name, `sep-${uniq()}@test.com`]);
  return insertId;
}

/** A standalone event created as the Admin's panel creates one. */
async function standalone(body: Record<string, unknown>): Promise<number> {
  const res = await request.post('/calendar-events').set(staff()).send({
    title: `Standalone ${uniq()}`, starts_at: wall(3, 10), ends_at: wall(3, 11), status: 'scheduled', ...body,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}

const add = (eventId: number, memberId: number, extra: Record<string, unknown> = {}, gid = gymId) =>
  request.post('/bookings').set(staff(gid)).send({ member_id: memberId, class_session_id: eventId, ...extra });

beforeAll(async () => {
  gymId = await createTestGym('Standalone Participants Gym');
  otherGymId = await createTestGym('Standalone Participants Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('staff assign members to a standalone event (#4576)', () => {
  it('books a member on an Open standalone event, listed and removed through the same endpoints', async () => {
    const eventId = await standalone({ event_type: 'public', capacity: 5 });
    const who = await member('Open guest');

    const res = await add(eventId, who);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'booked', class_session_id: eventId });

    const list = await request.get(`/bookings?session_id=${eventId}`).set(staff());
    expect(list.status).toBe(200);
    expect(list.body.map((b: any) => b.member_id)).toEqual([who]);
    // The standalone event is named by its own title, never an Activity's.
    expect(list.body[0].class_type_name).toMatch(/^Standalone /);

    const event = await request.get(`/calendar-events/${eventId}`).set(staff());
    expect(Number(event.body.booked_count)).toBe(1);

    const removed = await request.delete(`/bookings/${res.body.id}`).set(staff());
    expect(removed.status).toBeLessThan(300);
    const after = await request.get(`/bookings?session_id=${eventId}&status=booked`).set(staff());
    expect(after.body).toHaveLength(0);
  });

  it('books a member on a Private standalone event too', async () => {
    const eventId = await standalone({ event_type: 'private', capacity: 2 });
    expect((await add(eventId, await member('Private guest'))).status).toBe(201);
  });

  it("reports the event's own effective capacity and Waitlist, the panel's inputs", async () => {
    const eventId = await standalone({ event_type: 'public', capacity: 7, waitlist_mode: 'open' });
    const res = await request.get(`/calendar-events/${eventId}`).set(staff());
    expect(res.status).toBe(200);
    expect(Number(res.body.effective_capacity)).toBe(7);
    expect(res.body.effective_waitlist_mode).toBe('open');

    const unlimited = await standalone({ event_type: 'public' });
    const listed = await request.get(`/calendar-events/${unlimited}`).set(staff());
    expect(listed.body.effective_capacity).toBeNull();
    expect(listed.body.effective_waitlist_mode).toBeNull();
  });

  it('holds its own capacity: a full event refuses, queues while its Waitlist is open, and staff may force', async () => {
    const closed = await standalone({ event_type: 'public', capacity: 1, waitlist_mode: 'disabled' });
    expect((await add(closed, await member('First'))).status).toBe(201);
    const second = await member('Second');
    const refused = await add(closed, second);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('session_full_waitlist_not_open');
    const forced = await add(closed, second, { force: true });
    expect(forced.status).toBe(201);
    expect(forced.body.over_capacity).toBe(true);

    const open = await standalone({ event_type: 'public', capacity: 1, waitlist_mode: 'open' });
    expect((await add(open, await member('Seat'))).status).toBe(201);
    const queued = await add(open, await member('Queue'), { waitlist: true });
    expect(queued.status).toBe(201);
    expect(queued.body.status).toBe('waitlisted');
  });

  it('treats a standalone event with no limit from any source as unlimited', async () => {
    const eventId = await standalone({ event_type: 'public' });
    for (const name of ['A', 'B', 'C']) {
      const res = await add(eventId, await member(`Unlimited ${name}`));
      expect(res.status).toBe(201);
      expect(res.body.over_capacity).toBe(false);
    }
  });

  it('keeps a member from booking a Public standalone event themselves (#4496)', async () => {
    const eventId = await standalone({ event_type: 'public', capacity: 5 });
    const who = await member('Self service');
    expect((await request.post('/me/bookings').set(asMember(who)).send({ class_session_id: eventId })).status).toBe(404);
  });

  it("is 404 from another gym and 401 without credentials", async () => {
    const eventId = await standalone({ event_type: 'public', capacity: 5 });
    const outsider = await member('Outsider', otherGymId);
    expect((await add(eventId, outsider, {}, otherGymId)).status).toBe(404);
    const insider = await member('Insider');
    expect((await request.post('/bookings').set('x-gym-id', gymId).send({ member_id: insider, class_session_id: eventId })).status).toBe(401);
  });
});
