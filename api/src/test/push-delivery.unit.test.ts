// #1072 (mobile app WP1) — the pure half of push delivery: which credentials
// this deployment holds, what one FCM message looks like, and when a failed
// send means the token is dead.
//
// No network: `domain/pushDelivery.ts` exists precisely so these three
// decisions are assertable without one.

import { describe, expect, it } from 'vitest';
import { COMMUNICATION_ICONS } from '../domain/staffCommunication';
import {
  buildPushMessage,
  fcmErrorCode,
  fcmSendUrl,
  normalizePrivateKey,
  parseServiceAccounts,
  pushFailureAction,
} from '../domain/pushDelivery';

const ACCOUNT = {
  project_id: 'cordel-fitness-dev',
  client_email: 'push@cordel-fitness-dev.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n',
};

describe('parseServiceAccounts', () => {
  it('reads one app', () => {
    const { accounts, errors } = parseServiceAccounts(JSON.stringify({ 'com.cordel.fitness': ACCOUNT }));
    expect(errors).toEqual([]);
    const account = accounts.get('com.cordel.fitness');
    expect(account).toMatchObject({
      appId: 'com.cordel.fitness',
      projectId: 'cordel-fitness-dev',
      clientEmail: 'push@cordel-fitness-dev.iam.gserviceaccount.com',
    });
    // The escaped newlines of a PEM pasted into an env var are repaired, or
    // `crypto.createSign` rejects the key with an opaque OpenSSL error.
    expect(account!.privateKey).toContain('\n');
    expect(account!.privateKey).not.toContain('\\n');
  });

  it('reads several apps, which is what stage 2 adds', () => {
    const { accounts, errors } = parseServiceAccounts(JSON.stringify({
      'com.cordel.fitness': ACCOUNT,
      'com.gym.alpha': { ...ACCOUNT, project_id: 'gym-alpha' },
    }));
    expect(errors).toEqual([]);
    expect([...accounts.keys()]).toEqual(['com.cordel.fitness', 'com.gym.alpha']);
    expect(accounts.get('com.gym.alpha')!.projectId).toBe('gym-alpha');
  });

  it('is empty, and silent, with no configuration at all', () => {
    for (const raw of [undefined, null, '', '   ']) {
      const { accounts, errors } = parseServiceAccounts(raw);
      expect(accounts.size).toBe(0);
      expect(errors).toEqual([]);
    }
  });

  it('reads the same object base64-encoded, which is how deploy.yml carries it', () => {
    const json = JSON.stringify({ 'com.cordel.fitness': ACCOUNT });
    const { accounts, errors } = parseServiceAccounts(Buffer.from(json, 'utf8').toString('base64'));
    expect(errors).toEqual([]);
    expect(accounts.get('com.cordel.fitness')!.projectId).toBe('cordel-fitness-dev');
  });

  it('reports rather than throws on malformed JSON', () => {
    const { accounts, errors } = parseServiceAccounts('{not json');
    expect(accounts.size).toBe(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('not valid JSON');
  });

  it('refuses a non-object and an array', () => {
    for (const raw of ['"x"', '5', '[]', 'null']) {
      const { accounts, errors } = parseServiceAccounts(raw);
      expect(accounts.size).toBe(0);
      expect(errors.length).toBeGreaterThan(0);
    }
  });

  it('drops an incomplete entry and keeps the others', () => {
    const { accounts, errors } = parseServiceAccounts(JSON.stringify({
      'com.cordel.fitness': ACCOUNT,
      'com.gym.broken': { project_id: 'only-this' },
      'com.gym.wrong-shape': 'nope',
      '': ACCOUNT,
    }));
    expect([...accounts.keys()]).toEqual(['com.cordel.fitness']);
    expect(errors.join(' ')).toContain('client_email');
    expect(errors.join(' ')).toContain('private_key');
    expect(errors.join(' ')).toContain('service-account object');
    expect(errors.join(' ')).toContain('empty app id');
  });
});

describe('normalizePrivateKey', () => {
  it('leaves a real multi-line key alone', () => {
    const real = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n';
    expect(normalizePrivateKey(real)).toBe(real);
  });
});

describe('fcmSendUrl', () => {
  it('is the HTTP v1 endpoint for that project', () => {
    expect(fcmSendUrl('cordel-fitness-dev'))
      .toBe('https://fcm.googleapis.com/v1/projects/cordel-fitness-dev/messages:send');
  });
});

describe('buildPushMessage', () => {
  const content = {
    type: 'booking_confirmed',
    entityType: 'session' as const,
    entityId: 42,
    payload: { title: 'Yoga', starts_at: '2026-10-05T10:00:00.000Z' },
  };

  it('carries the type and entity as strings, for routing', () => {
    const message = buildPushMessage('tok-1', content) as any;
    expect(message.message.token).toBe('tok-1');
    expect(message.message.data).toEqual({
      type: 'booking_confirmed',
      entity_type: 'session',
      entity_id: '42',
      payload: JSON.stringify({ starts_at: '2026-10-05T10:00:00.000Z' }),
    });
    // Every FCM data value must be a string.
    for (const value of Object.values(message.message.data)) expect(typeof value).toBe('string');
  });

  it('uses the payload\'s own title and composes no body', () => {
    const message = buildPushMessage('tok-1', content) as any;
    expect(message.message.notification).toEqual({ title: 'Yoga' });
    expect(message.message.notification.body).toBeUndefined();
  });

  it('carries the gym\'s own text as the body of a staff message, and of nothing else', () => {
    const staff = buildPushMessage('tok-1', {
      type: 'staff_message', entityType: null, entityId: null,
      payload: { title: 'Gym closed', message: '  We are closed on Friday.  ', sender_first_name: 'Oscar' },
    }) as any;
    expect(staff.message.notification).toEqual({ title: 'Gym closed', body: 'We are closed on Friday.' });

    // A `message` on another type is not a sentence we may show unrendered.
    const other = buildPushMessage('tok-1', { ...content, payload: { title: 'Yoga', message: 'x' } }) as any;
    expect(other.message.notification).toEqual({ title: 'Yoga' });
  });

  it('sends a staff message with a blank or non-string message as title only', () => {
    for (const message of ['', '   ', 7, undefined]) {
      const m = buildPushMessage('tok-1', {
        type: 'staff_message', entityType: null, entityId: null, payload: { title: 'Hi', message },
      }) as any;
      expect(m.message.notification).toEqual({ title: 'Hi' });
    }
  });

  it('prefixes a staff message title with its icon\'s emoji, and nothing else gets one', () => {
    const staff = (payload: Record<string, unknown>, type = 'staff_message') =>
      (buildPushMessage('tok-1', { type, entityType: null, entityId: null, payload }) as any).message;

    const withIcon = staff({ title: 'Gym closed', message: 'Friday', icon: 'trophy' });
    expect(withIcon.notification).toEqual({ title: '🏆 Gym closed', body: 'Friday' });
    // The icon reaches the handset only through the title; the Alerts page reads
    // it from the stored payload, never from the push.
    expect(JSON.parse(withIcon.data.payload).icon).toBeUndefined();

    // No icon, an unknown one, or a blank title: the title stays as it was.
    expect(staff({ title: 'Hi' }).notification).toEqual({ title: 'Hi' });
    expect(staff({ title: 'Hi', icon: 'not_an_icon' }).notification).toEqual({ title: 'Hi' });
    expect(staff({ title: '  ', icon: 'trophy' }).notification).toBeUndefined();

    // An icon on another type is not ours to draw.
    expect(staff({ title: 'Yoga', icon: 'trophy' }, 'booking_confirmed').notification).toEqual({ title: 'Yoga' });
    // #4602: a Staff booking alert draws its calendar as a staff message does.
    expect(staff({ title: 'Yoga', icon: 'calendar' }, 'staff_booking_waitlisted').notification?.title).toMatch(/^\S+ Yoga$/);
  });

  it('has an emoji for every communication icon', () => {
    for (const icon of COMMUNICATION_ICONS) {
      const m = buildPushMessage('tok-1', {
        type: 'staff_message', entityType: null, entityId: null, payload: { title: 'T', icon },
      }) as any;
      expect(m.message.notification.title).toMatch(/^\S+ T$/);
      expect(m.message.notification.title).not.toBe('T');
    }
  });

  it('omits the notification block entirely when there is no title', () => {
    for (const payload of [{}, { title: '' }, { title: '   ' }, { title: 7 }]) {
      const message = buildPushMessage('tok-1', { ...content, payload }) as any;
      expect(message.message.notification).toBeUndefined();
      expect(message.message.data.type).toBe('booking_confirmed');
    }
  });

  it('sends Firebase only what a tap routes on, never the names or text in the payload', () => {
    const payload = {
      title: 'Yoga', starts_at: '2026-10-05T10:00:00.000Z',
      trainer_name: 'Marta Puig', center_name: 'Centre Gràcia', space_name: 'Sala 2',
      cancelled_by_name: 'Joan Garcia', sender_first_name: 'Oscar', sender_staff_id: 7,
      message: 'See you there', icon: 'calendar',
    };
    const message = buildPushMessage('tok-1', {
      type: 'family_booking_cancelled', entityType: 'session', entityId: 9, payload,
    }) as any;
    expect(Object.keys(message.message.data).sort()).toEqual(['entity_id', 'entity_type', 'payload', 'type']);
    expect(JSON.parse(message.message.data.payload)).toEqual({ starts_at: '2026-10-05T10:00:00.000Z' });
    const sent = JSON.stringify(message.message.data);
    for (const name of ['Marta', 'Gràcia', 'Sala 2', 'Joan', 'Oscar', 'See you there']) {
      expect(sent).not.toContain(name);
    }
  });

  it('sends an empty data payload when the alert has no start date', () => {
    const message = buildPushMessage('tok-1', {
      type: 'staff_message', entityType: null, entityId: null,
      payload: { title: 'Hi', message: 'Body', starts_at: 12 },
    }) as any;
    expect(message.message.data.payload).toBe('{}');
    // The visible notification is unchanged by what data carries.
    expect(message.message.notification).toEqual({ title: 'Hi', body: 'Body' });
  });

  it('reports a null entity as an empty string rather than "null"', () => {
    const message = buildPushMessage('tok-1', {
      type: 'recurring_booking_skipped', entityType: null, entityId: null, payload: {},
    }) as any;
    expect(message.message.data.entity_type).toBe('');
    expect(message.message.data.entity_id).toBe('');
  });
});

describe('pushFailureAction', () => {
  it('deletes a token FCM says is gone', () => {
    expect(pushFailureAction(404, 'UNREGISTERED')).toBe('delete');
    expect(pushFailureAction(404, null)).toBe('delete');
    expect(pushFailureAction(403, 'SENDER_ID_MISMATCH')).toBe('delete');
  });

  it('keeps a token on INVALID_ARGUMENT', () => {
    // FCM answers it for a malformed *message* too, so deleting here would
    // empty the table on the first bug in buildPushMessage().
    expect(pushFailureAction(400, 'INVALID_ARGUMENT')).toBe('keep');
  });

  it('keeps a token on an unknown outcome', () => {
    expect(pushFailureAction(429, 'QUOTA_EXCEEDED')).toBe('keep');
    expect(pushFailureAction(500, 'INTERNAL')).toBe('keep');
    expect(pushFailureAction(503, 'UNAVAILABLE')).toBe('keep');
    expect(pushFailureAction(401, 'UNAUTHENTICATED')).toBe('keep');
    expect(pushFailureAction(400, null)).toBe('keep');
  });
});

describe('fcmErrorCode', () => {
  it('reads the code out of error.details', () => {
    expect(fcmErrorCode({
      error: {
        code: 404,
        status: 'NOT_FOUND',
        details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }],
      },
    })).toBe('UNREGISTERED');
  });

  it('falls back to error.status when no detail names one', () => {
    expect(fcmErrorCode({ error: { status: 'INVALID_ARGUMENT' } })).toBe('INVALID_ARGUMENT');
  });

  it('is null for a body that carries no error at all', () => {
    for (const body of [null, undefined, {}, { error: 'text' }, { error: { details: [] } }]) {
      expect(fcmErrorCode(body)).toBeNull();
    }
  });
});
