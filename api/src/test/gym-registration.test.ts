// #3931: Cordel's Add gym collects the Contact Person and the Tax Profile with
// the gym, and `⋮ → Edit` writes all three in one PUT.

import { afterAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request, GYM_REGISTRATION_FIELDS } from './helpers';

const createdGymIds: string[] = [];

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' },
          fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
          emailAddresses: [], primaryEmailAddressId: null,
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

afterAll(async () => {
  if (createdGymIds.length > 0) {
    const marks = createdGymIds.map(() => '?').join(',');
    await db.query(`DELETE FROM products WHERE gym_id IN (${marks})`, createdGymIds);
    await db.query(`DELETE FROM gyms WHERE id IN (${marks})`, createdGymIds);
  }
  await cleanupTestGyms();
  await db.end();
});

async function create(body: Record<string, unknown>) {
  const res = await request.post('/platform/gyms').set('Authorization', TEST_AUTH_HEADER).send(body);
  if (res.status === 201 && res.body?.id) createdGymIds.push(res.body.id);
  return res;
}

describe('POST /platform/gyms (#3931)', () => {
  it('refuses a gym without its contact person', async () => {
    const { contact_phone: _omit, ...rest } = GYM_REGISTRATION_FIELDS;
    const res = await create({ ...rest, name: `No Phone Gym ${Date.now()}` });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/contact_phone/);
  });

  it('refuses a gym without its fiscal information', async () => {
    const { cif: _omit, ...rest } = GYM_REGISTRATION_FIELDS;
    const res = await create({ ...rest, name: `No CIF Gym ${Date.now()}` });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cif/);
  });

  it('refuses a tax number that is not valid for its type', async () => {
    const res = await create({ ...GYM_REGISTRATION_FIELDS, cif: 'NOT-A-NIF-123', name: `Bad CIF Gym ${Date.now()}` });
    expect(res.status).toBe(400);
  });

  it('persists the general, contact and fiscal information together', async () => {
    const res = await create({
      ...GYM_REGISTRATION_FIELDS,
      name: `Full Gym ${Date.now()}`,
      contact_address: 'Carrer Major 1',
      contact_city: 'Girona',
      contact_country_code: 'es',
      fiscal_city: 'Girona',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      contact_first_name: 'Ana',
      contact_last_name: 'García',
      contact_tax_id: '12345678Z',
      contact_phone: '+34 600 000 000',
      contact_country_code: 'ES',
      contact_city: 'Girona',
      legal_name: 'Test Gym SL',
      country_code: 'ES',
      tax_id_type: 'nif',
      cif: 'B12345678',
      fiscal_address: 'Carrer Major 1',
      fiscal_city: 'Girona',
    });
    const { rows } = await db.query<{ event_type: string }>(
      'SELECT event_type FROM compliance_audit_events WHERE gym_id = ?',
      [res.body.id],
    );
    expect(rows.map((r) => r.event_type)).toEqual(['tax_profile_updated']);

    // The tenant read of Settings → Tax & Compliance sees what was saved.
    const { rows: profile } = await db.query<{ legal_name: string }>('SELECT legal_name FROM gyms WHERE id = ?', [res.body.id]);
    expect(profile[0].legal_name).toBe('Test Gym SL');
  });

  it('serves the fiscal options to the Add form without a gym', async () => {
    const res = await request.get('/platform/gyms/tax-profile-options').set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.countries).toContain('ES');
    expect(res.body.tax_id_types.ES).toContain('nif');
  });
});

describe('PUT /platform/gyms/:id (#3931)', () => {
  async function newGym() {
    const res = await create({ ...GYM_REGISTRATION_FIELDS, name: `Edit Gym ${Date.now()}-${Math.random()}` });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  it('writes general, contact and fiscal changes in one save', async () => {
    const id = await newGym();
    const res = await request.put(`/platform/gyms/${id}`).set('Authorization', TEST_AUTH_HEADER).send({
      ...GYM_REGISTRATION_FIELDS,
      name: 'Renamed Gym',
      contact_phone: '+34 611 111 111',
      fiscal_address: 'Avinguda Nova 2',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Renamed Gym', contact_phone: '+34 611 111 111', fiscal_address: 'Avinguda Nova 2' });
    const { rows } = await db.query<{ description: string }>(
      "SELECT description FROM compliance_audit_events WHERE gym_id = ? ORDER BY id",
      [id],
    );
    expect(rows).toHaveLength(2);
    expect(rows[1].description).toMatch(/fiscal_address/);
  });

  it('records no compliance event when the fiscal information did not change', async () => {
    const id = await newGym();
    const res = await request.put(`/platform/gyms/${id}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ ...GYM_REGISTRATION_FIELDS, name: 'Same Fiscal Gym' });
    expect(res.status).toBe(200);
    const { rows } = await db.query('SELECT id FROM compliance_audit_events WHERE gym_id = ?', [id]);
    expect(rows).toHaveLength(1);
  });

  it('refuses to clear a required contact field and writes nothing', async () => {
    const id = await newGym();
    const res = await request.put(`/platform/gyms/${id}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Should Not Save', contact_first_name: '' });
    expect(res.status).toBe(400);
    const { rows } = await db.query<{ name: string; contact_first_name: string }>(
      'SELECT name, contact_first_name FROM gyms WHERE id = ?', [id],
    );
    expect(rows[0]).toMatchObject({ contact_first_name: 'Ana' });
    expect(rows[0].name).not.toBe('Should Not Save');
  });

  it('refuses an incomplete fiscal profile and writes nothing', async () => {
    const id = await newGym();
    const res = await request.put(`/platform/gyms/${id}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Should Not Save Either', legal_name: '' });
    expect(res.status).toBe(400);
    const { rows } = await db.query<{ name: string; legal_name: string }>('SELECT name, legal_name FROM gyms WHERE id = ?', [id]);
    expect(rows[0].legal_name).toBe('Test Gym SL');
    expect(rows[0].name).not.toBe('Should Not Save Either');
  });

  it('keeps a general-only edit working for a gym with no contact on file', async () => {
    const legacyId = await createTestGym('Legacy Gym Without Contact');
    const put = await request.put(`/platform/gyms/${legacyId}`).set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Legacy Gym Renamed' });
    expect(put.status).toBe(200);
    expect(put.body.contact_first_name).toBeNull();
  });
});
