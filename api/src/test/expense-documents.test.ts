// #4833 stage 3 — the documents of an expense: uploaded as raw bytes into the private bucket
// (mocked here, in memory), listed on the expense and read back only through the API.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const bucket = vi.hoisted(() => ({
  objects: new Map<string, { body: Buffer; contentType: string }>(), configured: true, onPut: null as null | (() => Promise<void>),
}));
vi.mock('../infra/private-storage', () => ({
  isPrivateStorageConfigured: () => bucket.configured,
  putPrivateDocument: async (key: string, body: Buffer, contentType: string) => {
    bucket.objects.set(key, { body, contentType });
    await bucket.onPut?.();
    return key;
  },
  getPrivateDocument: async (key: string) => bucket.objects.get(key)!,
  deleteUnrecordedExpenseDocumentObject: async (key: string) => { bucket.objects.delete(key); },
}));

const caller = vi.hoisted(() => ({ userId: 'test-user-id' }));
vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockImplementation(async () => ({ sub: caller.userId })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User', emailAddresses: [], primaryEmailAddressId: null,
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

import { EXPENSE_DOCUMENT_MAX_BYTES, EXPENSE_MAX_DOCUMENTS } from '../domain/expenseDocuments';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, eventually, request,
} from './helpers';

const FLAGS = ['finance.expenses', 'finance.expenses.expenses'];
const PDF = Buffer.from('%PDF-1.7\n\xff\xfe\x00 binary', 'latin1');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest')]);

let originalFlags: { feature_key: string; enabled: number }[] = [];
let gymId: string;
let otherGymId: string; // TEST_USER_ID is its admin too

async function setFlag(key: string, enabled: number) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  invalidateFeatureFlagsCache();
}

beforeAll(async () => {
  originalFlags = (await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?)', FLAGS)).rows;
  for (const key of FLAGS) await setFlag(key, 1);
  gymId = await createTestGym('Expense Documents Gym');
  otherGymId = await createTestGym('Expense Documents Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  for (const role of ['accountant', 'nutritionist'] as const) await createTestMembership(gymId, role, `documents-${role}`);
});

beforeEach(() => {
  bucket.objects.clear();
  bucket.configured = true;
  bucket.onPut = null;
  caller.userId = TEST_USER_ID;
});

afterAll(async () => {
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  await cleanupTestGyms();
  await db.end();
});

const call = (method: 'get' | 'post' | 'delete', path: string, gym = gymId) =>
  request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function createExpense(): Promise<number> {
  const res = await call('post', '/expenses').send({
    name: 'Rent', issue_date: '2026-03-10', lines: [{ description: 'Concept', unit_price: '100', tax_rate: '0' }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

interface Upload { file?: Buffer; name?: string; type?: string; contentType?: string; gym?: string }
const upload = (expenseId: number, { file = PDF, name = 'invoice.pdf', type = 'invoice', contentType = 'application/pdf', gym = gymId }: Upload = {}) =>
  call('post', `/expenses/${expenseId}/documents`, gym).query({ document_type: type, file_name: name })
    .set('Content-Type', contentType).send(file);

const fileOf = (expenseId: number, documentId: number, gym = gymId) =>
  call('get', `/expenses/${expenseId}/documents/${documentId}/file`, gym).buffer(true).parse((res, done) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => done(null, Buffer.concat(chunks)));
  });

async function rowsOf(expenseId: number) {
  return (await db.query<any>('SELECT * FROM expense_documents WHERE expense_id = ? ORDER BY id', [expenseId])).rows;
}

/** The file goes once the refusal has been answered. */
const fileRemoved = async () => expect(await eventually(async () => bucket.objects.size, (n) => n === 0)).toBe(0);

describe('uploading and reading a document', () => {
  it('keeps the file in the private bucket, lists it on the expense and gives back the same bytes', async () => {
    const expenseId = await createExpense();
    const res = await upload(expenseId, { name: 'C:\\fakepath\\Factura nº 7 «març» (1).pdf' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.documents).toHaveLength(1);
    const document = res.body.documents[0];
    expect(document).toMatchObject({
      document_type: 'invoice', file_name: 'Factura nº 7 «març» (1).pdf', content_type: 'application/pdf', size_bytes: PDF.length,
    });

    const [row] = await rowsOf(expenseId);
    expect(row.created_by).toBeTruthy();
    expect(row.storage_key).toMatch(new RegExp(`^gyms/${gymId}-[^/]+/expenses/[0-9a-f-]{36}\\.pdf$`));
    expect([...bucket.objects.keys()]).toEqual([row.storage_key]);

    const detail = await call('get', `/expenses/${expenseId}`);
    expect(detail.body.documents).toEqual(res.body.documents);
    expect(JSON.stringify(detail.body)).not.toContain('storage_key');
    expect(JSON.stringify(detail.body)).not.toContain(row.storage_key);

    const file = await fileOf(expenseId, document.id);
    expect(file.status).toBe(200);
    expect(file.body.equals(PDF)).toBe(true);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    const name = /filename\*=UTF-8''(\S+)$/.exec(file.headers['content-disposition'])![1];
    expect(decodeURIComponent(name)).toBe('Factura nº 7 «març» (1).pdf');
  });

  it('takes what the file is from its bytes, not from the type or name it was sent with', async () => {
    const expenseId = await createExpense();
    const res = await upload(expenseId, { file: PNG, name: 'scan.pdf', contentType: 'application/pdf', type: 'receipt' });
    expect(res.status).toBe(201);
    expect(res.body.documents[0]).toMatchObject({ content_type: 'image/png', document_type: 'receipt' });
    expect((await fileOf(expenseId, res.body.documents[0].id)).headers['content-type']).toBe('image/png');

    const html = await upload(expenseId, { file: Buffer.from('<html><script>1</script></html>') });
    expect(html.status).toBe(415);
    expect(html.body.code).toBe('expense_document_format');
    expect(bucket.objects.size).toBe(1);
  });

  it('refuses an empty body, a JSON body, an unknown type, a missing name and a file over the limit', async () => {
    const expenseId = await createExpense();
    expect((await upload(expenseId, { file: Buffer.alloc(0) })).status).toBe(400);
    expect((await call('post', `/expenses/${expenseId}/documents`).query({ document_type: 'invoice', file_name: 'a.pdf' }).send({ a: 1 })).status).toBe(400);
    expect((await upload(expenseId, { type: 'selfie' })).status).toBe(400);
    expect((await upload(expenseId, { name: '  ' })).status).toBe(400);
    expect((await upload(expenseId, { file: Buffer.concat([PDF, Buffer.alloc(EXPENSE_DOCUMENT_MAX_BYTES)]) })).status).toBe(413);
    expect(bucket.objects.size).toBe(0);
    expect(await rowsOf(expenseId)).toEqual([]);
  });

  it('answers 503 when the deployment has no private storage', async () => {
    const expenseId = await createExpense();
    bucket.configured = false;
    const res = await upload(expenseId);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('expense_documents_unavailable');
  });

  it('has a limit of documents per expense, and the file of a refused one does not stay', async () => {
    const expenseId = await createExpense();
    for (let i = 0; i < EXPENSE_MAX_DOCUMENTS; i++) {
      await db.query(
        `INSERT INTO expense_documents (gym_id, expense_id, document_type, file_name, content_type, size_bytes, storage_key)
         VALUES (?, ?, 'other', 'a.pdf', 'application/pdf', 1, ?)`, [gymId, expenseId, `limit-${expenseId}-${i}`]);
    }
    const res = await upload(expenseId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('expense_document_limit');
    await fileRemoved();
  });

  it('refuses it, and removes the file, when the expense is cancelled while the file is being stored', async () => {
    const expenseId = await createExpense();
    bucket.onPut = async () => { await db.query("UPDATE expenses SET status = 'cancelled' WHERE id = ?", [expenseId]); };
    const res = await upload(expenseId);
    expect(res.status).toBe(409);
    await fileRemoved();
    expect(await rowsOf(expenseId)).toEqual([]);
  });
});

describe('deleting a document', () => {
  it('is logical: it leaves the expense and can no longer be read, while its row and file stay', async () => {
    const expenseId = await createExpense();
    const documentId = (await upload(expenseId)).body.documents[0].id;
    const res = await call('delete', `/expenses/${expenseId}/documents/${documentId}`);
    expect(res.status).toBe(200);
    expect(res.body.documents).toEqual([]);
    expect((await fileOf(expenseId, documentId)).status).toBe(404);
    expect((await call('delete', `/expenses/${expenseId}/documents/${documentId}`)).status).toBe(404);
    const [row] = await rowsOf(expenseId);
    expect(row.deleted_at).not.toBeNull();
    expect(row.deleted_by).toBeTruthy();
    expect(bucket.objects.has(row.storage_key)).toBe(true);
  });

  it('a cancelled expense keeps its documents: they are read, not added or deleted', async () => {
    const expenseId = await createExpense();
    const documentId = (await upload(expenseId)).body.documents[0].id;
    expect((await call('post', `/expenses/${expenseId}/cancel`)).status).toBe(200);
    expect((await upload(expenseId)).body.code).toBe('expense_cancelled');
    expect((await call('delete', `/expenses/${expenseId}/documents/${documentId}`)).body.code).toBe('expense_cancelled');
    expect((await fileOf(expenseId, documentId)).status).toBe(200);
  });

  it('a deleted expense gives back none of its documents, and keeps them recorded', async () => {
    const expenseId = await createExpense();
    const documentId = (await upload(expenseId)).body.documents[0].id;
    expect((await call('delete', `/expenses/${expenseId}`)).status).toBe(204);
    expect((await fileOf(expenseId, documentId)).status).toBe(404);
    expect(await rowsOf(expenseId)).toHaveLength(1);
    await expect(db.query('DELETE FROM expenses WHERE id = ?', [expenseId])).rejects.toThrow(/foreign key/i);
  });
});

describe('access', () => {
  it('401 without a session', async () => {
    const expenseId = await createExpense();
    expect((await request.post(`/expenses/${expenseId}/documents`).set('x-gym-id', gymId)).status).toBe(401);
    expect((await request.get(`/expenses/${expenseId}/documents/1/file`).set('x-gym-id', gymId)).status).toBe(401);
  });

  it('a role that only reads opens a document but neither adds nor deletes one; one with no access does nothing', async () => {
    const expenseId = await createExpense();
    const documentId = (await upload(expenseId)).body.documents[0].id;
    for (const [role, read] of [['accountant', 200], ['nutritionist', 403]] as const) {
      caller.userId = `documents-${role}`;
      expect((await fileOf(expenseId, documentId)).status, role).toBe(read);
      expect((await upload(expenseId)).status, role).toBe(403);
      expect((await call('delete', `/expenses/${expenseId}/documents/${documentId}`)).status, role).toBe(403);
    }
    expect(bucket.objects.size).toBe(1);
  });

  it("another gym neither reads, adds nor deletes it, and a document answers only on its own expense", async () => {
    const expenseId = await createExpense();
    const documentId = (await upload(expenseId)).body.documents[0].id;
    expect((await fileOf(expenseId, documentId, otherGymId)).status).toBe(404);
    expect((await upload(expenseId, { gym: otherGymId })).status).toBe(404);
    expect((await call('delete', `/expenses/${expenseId}/documents/${documentId}`, otherGymId)).status).toBe(404);
    const sibling = await createExpense();
    expect((await fileOf(sibling, documentId)).status).toBe(404);
    expect((await call('delete', `/expenses/${sibling}/documents/${documentId}`)).status).toBe(404);
    expect(bucket.objects.size).toBe(1);
  });
});

describe('audit', () => {
  it('adding and deleting a document are recorded on its expense, without the key', async () => {
    const expenseId = await createExpense();
    const documentId = (await upload(expenseId)).body.documents[0].id;
    await call('delete', `/expenses/${expenseId}/documents/${documentId}`);
    const rows = await eventually(async () => (await db.query<any>(
      "SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = 'expense' AND entity_id = ?", [gymId, String(expenseId)])).rows,
    (r) => r.some((x) => x.action === 'delete_document'));
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['add_document', 'delete_document']));
    expect(JSON.stringify(rows)).toContain('invoice.pdf');
    expect(JSON.stringify(rows)).not.toContain('/expenses/');
  });
});
