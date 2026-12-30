// Tests for the platform-payment-token-key.ts router
//
// #4860 — a superadmin generates and rotates the key that encrypts the MONEI token and sequence id
// of a gym's saved cards: every card is re-encrypted or nothing changes, the cards can still be
// charged, and neither a key nor a credential leaves through it.
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { storeCardCredentials } from '../api/payment-token';
import { PAYMENT_TOKENS_KEY_ENV } from '../domain/paymentTokenEncryption';
import { db } from '../infra/db';
import { openCard } from '../infra/gym-payment-token-keys';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { openedCardOf, setPaymentTokensKey, storedCardOf } from './paymentTokenFixture';

// The token says who calls, not shared state: here both users send requests at the same time.
const SUPERADMIN = vi.hoisted(() => 'payment-key-superadmin');

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockImplementation(async (token: string) => ({ sub: token === SUPERADMIN ? SUPERADMIN : 'test-user-id' })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async (userId: string) => ({
          publicMetadata: userId === SUPERADMIN ? { platform_role: 'superadmin' } : {},
          fullName: userId === SUPERADMIN ? 'Key Operator' : 'Test User',
          firstName: 'Test',
          lastName: 'User',
          emailAddresses: [],
          primaryEmailAddressId: null,
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

let ddl: mysql.Connection; // MySQL refuses CREATE TRIGGER as a prepared statement, which `db.query` sends

beforeAll(async () => {
  const [host, port] = process.env.CORDEL_FITNESS_DB_HOST!.split(':');
  ddl = await mysql.createConnection({
    host, port: Number(port ?? 3306), user: process.env.CORDEL_FITNESS_DB_USER,
    password: process.env.CORDEL_FITNESS_DB_PASSWORD, database: process.env.CORDEL_FITNESS_DB_NAME,
  });
});

afterAll(async () => {
  await ddl?.end();
  await cleanupTestGyms();
  await db.end();
});

interface Card { id: number; payment_token: string; sequence_id: string }

let count = 0;

async function newGym(): Promise<string> {
  const gym = await createTestGym('Payment Key Gym');
  await createTestMembership(gym, 'admin');
  return gym;
}

async function newMember(gym: string): Promise<Card> {
  count += 1;
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, 'Card', `ptk-${Date.now()}-${count}@test.com`]);
  return { id: Number(insertId), payment_token: `tok-secret-${count}`, sequence_id: `seq-secret-${count}` };
}

/** A card stored before encryption. */
async function plainCard(gym: string): Promise<Card> {
  const card = await newMember(gym);
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, updated_at)
     VALUES (?, ?, 'monei', ?, ?, '4242', '2026-01-02 03:04:05')`, [gym, card.id, card.payment_token, card.sequence_id]);
  return card;
}

/** A card as a settlement stores it. */
async function saveCard(gym: string, card: Card): Promise<Card> {
  await db.transaction(async (tx) => {
    const s = (await storeCardCredentials(tx, { gymId: gym, memberId: card.id }, { paymentToken: card.payment_token, sequenceId: card.sequence_id }))!;
    await tx.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, token_key_version)
       VALUES (?, ?, 'monei', ?, ?, ?)
       ON DUPLICATE KEY UPDATE payment_token = VALUES(payment_token), sequence_id = VALUES(sequence_id), token_key_version = VALUES(token_key_version)`,
      [gym, card.id, s.payment_token, s.sequence_id, s.token_key_version]);
  });
  return card;
}

const threeCards = async (gym: string) => [await saveCard(gym, await newMember(gym)), await saveCard(gym, await newMember(gym)), await saveCard(gym, await newMember(gym))];

const keyPath = (gym: string) => `/platform/gyms/${gym}/payment-token-key`;
const asOperator = { Authorization: `Bearer ${SUPERADMIN}` };
const asStaff = (gym: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });
const getKey = (gym: string) => request.get(keyPath(gym)).set(asOperator);
const generate = (gym: string) => request.post(`${keyPath(gym)}/generate`).set(asOperator);
const rotate = (gym: string, version: unknown) => request.post(`${keyPath(gym)}/rotate`).set(asOperator).send({ version });

async function expectReadable(cards: Card[]) {
  for (const { id, ...held } of cards) expect(await openedCardOf(id)).toEqual(held);
}

const rowsOf = async (table: string, gym: string) => (await db.query<any>(`SELECT * FROM ${table} WHERE gym_id = ? ORDER BY id`, [gym])).rows;
const stored = async (gym: string) => ({ keys: await rowsOf('gym_payment_token_keys', gym), cards: await rowsOf('payment_methods', gym) });
const auditRows = async (gym: string) => (await db.query<any>(
  "SELECT * FROM audit_logs WHERE entity_type = 'gym_payment_token_key' AND entity_id = ? ORDER BY id", [gym])).rows;
const auditActions = async (gym: string) => (await auditRows(gym)).map((r) => r.action);

/** Every card and the one key left are on `version`, and nothing is in plain text. */
async function expectVersion(gym: string, version: number) {
  const { keys, cards } = await stored(gym);
  expect(keys.map((k) => k.version)).toEqual([version]);
  for (const c of cards) {
    expect(c.token_key_version).toBe(version);
    expect(c.payment_token).toMatch(/^v2:/);
    expect(c.sequence_id).toMatch(/^v2:/);
  }
}

async function trigger(table: string, event: 'INSERT' | 'UPDATE', body: string) {
  await ddl.query(`CREATE TRIGGER test_payment_key BEFORE ${event} ON ${table} FOR EACH ROW BEGIN ${body} END`);
  return async () => { await ddl.query('DROP TRIGGER IF EXISTS test_payment_key'); };
}

describe('access and input', () => {
  it('refuses everyone but a superadmin', async () => {
    const gym = await newGym();
    await threeCards(gym);
    const before = await stored(gym);
    for (const action of ['generate', 'rotate']) {
      expect((await request.post(`${keyPath(gym)}/${action}`).send({ version: 1 })).status).toBe(401);
      expect((await request.post(`${keyPath(gym)}/${action}`).set(asStaff(gym)).send({ version: 1 })).status).toBe(403);
    }
    expect((await request.get(keyPath(gym))).status).toBe(401);
    expect((await request.get(keyPath(gym)).set(asStaff(gym))).status).toBe(403);
    expect(await stored(gym)).toEqual(before);
  });

  it('answers 404 for an unknown or a deleted gym', async () => {
    const deleted = await newGym();
    await db.query('UPDATE gyms SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deleted]);
    for (const gym of ['00000000-0000-0000-0000-000000000000', deleted]) {
      for (const res of [await getKey(gym), await generate(gym), await rotate(gym, 1)]) expect(res.status).toBe(404);
    }
  });

  it('refuses a version that is not a positive whole number', async () => {
    const gym = await newGym();
    await generate(gym);
    for (const version of [undefined, null, '1', 0, -1, 1.5]) expect((await rotate(gym, version)).status, String(version)).toBe(400);
    await expectVersion(gym, 1);
  });
});

describe('generating the first key', () => {
  it('encrypts the cards the gym already has, and no other gym is touched', async () => {
    const [gym, other] = [await newGym(), await newGym()];
    const cards = [await plainCard(gym), await plainCard(gym)];
    const otherCard = await plainCard(other);
    expect((await getKey(gym)).body).toEqual({ configured: true, key: null, cards: 2, cards_pending: 2 });

    const res = await generate(gym);
    expect(res.status, res.text).toBe(201);
    expect(res.body).toEqual({ configured: true, key: { version: 1, created_at: expect.any(String), created_by: 'Key Operator' }, cards: 2, cards_pending: 0 });
    await expectVersion(gym, 1);
    await expectReadable(cards);
    expect(new Date((await storedCardOf(cards[0].id)).updated_at).toISOString()).toBe('2026-01-02T03:04:05.000Z');
    expect(await storedCardOf(otherCard.id)).toMatchObject({ payment_token: otherCard.payment_token, token_key_version: null });
    expect((await auditRows(gym)).map((r) => [r.action, r.new_values])).toEqual([['key_generated', { version: 1, cards: 2 }]]);
  });

  it('gives each gym its own key, apart from its supplier IBAN key', async () => {
    const [gym, other] = [await newGym(), await newGym()];
    const [card] = [await saveCard(gym, await newMember(gym))];
    await generate(other);
    const { rows: ibanKeys } = await db.query<any>('SELECT 1 FROM gym_encryption_keys WHERE gym_id = ? AND created_by = ?', [gym, 'Key Operator']);
    expect(ibanKeys).toEqual([]);
    // The other gym's key does not open this one's.
    const { keys: [theirs] } = await stored(other);
    const { keys: [ours] } = await stored(gym);
    await db.query('UPDATE gym_payment_token_keys SET wrapped_key = ? WHERE id = ?', [theirs.wrapped_key, ours.id]);
    expect((await openCard(db, { gymId: gym, memberId: card.id }))!.reading).toEqual({ ok: false, reason: 'decrypt_failed' });
    await db.query('UPDATE gym_payment_token_keys SET wrapped_key = ? WHERE id = ?', [ours.wrapped_key, ours.id]);
    await expectReadable([card]);
  });

  it('keeps the key a gym already has, also with two requests at once', async () => {
    const gym = await newGym();
    const both = await Promise.all([generate(gym), generate(gym)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const before = await stored(gym);
    expect((await generate(gym)).status).toBe(409);
    expect((await rotate(gym, 1)).status).toBe(200);
    expect((await generate(gym)).status).toBe(409);
    expect(before.keys).toHaveLength(1);
    await expectVersion(gym, 2);
  });

  it.each<[string, string | undefined]>([['no', undefined], ['an invalid', 'c2hvcnQ=']])('creates nothing with %s master key', async (_what, value) => {
    const gym = await newGym();
    const card = await plainCard(gym);
    const restore = setPaymentTokensKey(value);
    try {
      expect((await getKey(gym)).body).toMatchObject({ configured: false, key: null });
      expect((await generate(gym)).status).toBe(503);
    } finally { restore(); }
    expect((await stored(gym)).keys).toEqual([]);
    expect(await storedCardOf(card.id)).toMatchObject({ payment_token: card.payment_token });
    expect((await generate(gym)).status).toBe(201);
    await expectReadable([card]);
  });
});

describe('rotating', () => {
  it('re-encrypts both credentials of every card with a new key, and the cards still charge', async () => {
    const [gym, other] = [await newGym(), await newGym()];
    const cards = await threeCards(gym);
    const otherCards = await threeCards(other);
    const [before, otherBefore] = [await stored(gym), await stored(other)];
    const res = await rotate(gym, 1);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ configured: true, key: { version: 2, created_at: expect.any(String), created_by: 'Key Operator' }, cards: 3, cards_pending: 0 });
    const after = await stored(gym);
    await expectVersion(gym, 2);
    const unchanged = (rows: any[]) => rows.map(({ payment_token: _t, sequence_id: _s, token_key_version: _v, ...rest }) => rest);
    expect(unchanged(after.cards)).toEqual(unchanged(before.cards));
    expect(new Set([...before.cards, ...after.cards].flatMap((c) => [c.payment_token, c.sequence_id])).size).toBe(12);
    expect(await stored(other)).toEqual(otherBefore);
    await expectReadable([...cards, ...otherCards]);
    cards.push(await saveCard(gym, await newMember(gym)));
    expect((await rotate(gym, 2)).status).toBe(200);
    await expectVersion(gym, 3);
    await expectReadable(cards);
  });

  it('also encrypts the cards that were still plain', async () => {
    const gym = await newGym();
    const cards = [await saveCard(gym, await newMember(gym)), await plainCard(gym)];
    expect((await getKey(gym)).body).toMatchObject({ cards: 2, cards_pending: 1 });
    expect((await rotate(gym, 1)).body).toMatchObject({ cards: 2, cards_pending: 0 });
    await expectVersion(gym, 2);
    await expectReadable(cards);
  });

  it('needs a key to replace, and does not rotate twice for a repeated request', async () => {
    const gym = await newGym();
    expect((await rotate(gym, 1)).status).toBe(409);
    const cards = await threeCards(gym);
    for (const version of [1, 2, 3]) {
      const both = await Promise.all([rotate(gym, version), rotate(gym, version)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      await expectVersion(gym, version + 1);
    }
    await expectReadable(cards);
  });
});

describe('a rotation that fails', () => {
  const rotated = 'NEW.token_key_version <> OLD.token_key_version';

  // [what goes wrong, its status, its cause → its removal]
  it.each<[string, number, (cards: Card[], gym: string) => Promise<() => Promise<void> | void>]>([
    ['a card that cannot be decrypted', 503, async (cards) => {
      const { sequence_id } = await storedCardOf(cards[2].id);
      const write = (v: string) => db.query('UPDATE payment_methods SET sequence_id = ? WHERE member_id = ?', [v, cards[2].id]);
      await write(`v2:${randomBytes(50).toString('base64')}`);
      return async () => { await write(sequence_id); };
    }],
    ['no master key', 503, async () => setPaymentTokensKey(undefined)],
    ['another master key', 503, async () => setPaymentTokensKey(randomBytes(32).toString('base64'))],
    ['an interruption at the last card', 500, async (cards) => trigger('payment_methods', 'UPDATE',
      `IF NEW.member_id = ${cards[2].id} AND ${rotated} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'interrupted'; END IF;`)],
    ['a value that is not stored as it was written', 503, async (cards) => trigger('payment_methods', 'UPDATE',
      `IF NEW.member_id = ${cards[2].id} AND ${rotated} THEN SET NEW.sequence_id = OLD.sequence_id; END IF;`)],
    ['a key that is not stored as it was written', 503, async (_cards, gym) => trigger('gym_payment_token_keys', 'INSERT',
      `IF NEW.gym_id = '${gym}' THEN SET NEW.wrapped_key = CONCAT('v1:', REVERSE(SUBSTRING(NEW.wrapped_key, 4))); END IF;`)],
  ])('changes nothing: %s', async (_what, status, breakIt) => {
    const gym = await newGym();
    const cards = await threeCards(gym);
    const repair = await breakIt(cards, gym);
    try {
      const before = await stored(gym);
      const res = await rotate(gym, 1);
      expect(res.status, res.text).toBe(status);
      expect(await stored(gym)).toEqual(before);
      expect((await auditActions(gym)).slice(1)).toEqual(['key_rotation_started', 'key_rotation_failed']);
    } finally {
      await repair();
    }
    await expectReadable(cards);
    expect((await rotate(gym, 1)).status).toBe(200);
    await expectVersion(gym, 2);
    await expectReadable(cards);
  });

  it('refuses to delete a key that a card still uses', async () => {
    const gym = await newGym();
    await threeCards(gym);
    await expect(db.query('DELETE FROM gym_payment_token_keys WHERE gym_id = ?', [gym])).rejects.toThrow(/foreign key/i);
  });
});

describe('what leaves the API', () => {
  it('holds no key and no credential, in an answer or in the audit log', async () => {
    const gym = await newGym();
    const cards = await threeCards(gym);
    const answers = [await getKey(gym)];
    const { keys: old } = await stored(gym);
    answers.push(await rotate(gym, 1), await rotate(gym, 1), await generate(gym));
    const rows = await auditRows(gym);
    expect(rows.map((r) => r.action)).toEqual(['key_generated', 'key_rotation_started', 'key_rotation_completed', 'key_rotation_started', 'key_rotation_failed']);
    for (const row of rows.slice(1)) expect(row).toMatchObject({ gym_id: gym, actor_user_id: SUPERADMIN, actor_name: 'Key Operator' });
    expect(rows[2].new_values).toEqual({ version: 2, cards: 3 });
    const text = JSON.stringify(rows) + answers.map((a) => a.text).join('');
    const secrets = [...cards.flatMap((c) => [c.payment_token, c.sequence_id]), ...[...old, ...(await stored(gym)).keys].map((k) => k.wrapped_key)];
    for (const secret of [...secrets, process.env[PAYMENT_TOKENS_KEY_ENV]!, 'v1:', 'v2:', 'wrapped']) expect(text).not.toContain(secret);
  });
});

describe('a gym at work', () => {
  it('keeps every card right while cards are saved, replaced and read during rotations', async () => {
    const gym = await newGym();
    const cards = await threeCards(gym);
    for (let round = 1; round <= 8; round += 1) {
      const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const fresh = await Promise.all([newMember(gym), newMember(gym)]);
      const replaced = { ...cards[0], payment_token: `tok-again-${round}`, sequence_id: `seq-again-${round}` };
      const [rotation, , , , reads] = await Promise.all([
        later(round * 2).then(() => rotate(gym, round)), // a different moment of the others' work each round
        saveCard(gym, fresh[0]), saveCard(gym, fresh[1]), saveCard(gym, replaced),
        Promise.all(Array.from({ length: 12 }, async (_x, i) => { await later(i * 2); return openCard(db, { gymId: gym, memberId: cards[1].id }); })),
      ]);
      expect(rotation.status, rotation.text).toBe(200);
      for (const r of reads) expect(r!.reading).toEqual({ ok: true, paymentToken: cards[1].payment_token, sequenceId: cards[1].sequence_id });
      cards[0] = replaced;
      cards.push(...fresh);
      await expectVersion(gym, round + 1);
      await expectReadable(cards);
    }
  });

  it('creates one key when the first cards are saved at once', async () => {
    const gym = await newGym();
    const cards = await Promise.all([newMember(gym), newMember(gym), newMember(gym)]);
    await Promise.all(cards.map((c) => saveCard(gym, c)));
    await expectVersion(gym, 1);
    expect(await auditActions(gym)).toEqual(['key_generated']);
    await expectReadable(cards);
  });
});
