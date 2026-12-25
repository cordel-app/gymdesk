import { afterEach, describe, expect, it, vi } from 'vitest';
import supertest from 'supertest';

// The apps' proxies forward any path to the API, so what the API serves without
// a session is public in a deployed environment.
let closeDb: () => Promise<unknown>;

async function appWith(nodeEnv: string) {
  vi.stubEnv('NODE_ENV', nodeEnv);
  vi.resetModules();
  const { app } = await import('../app');
  const { db } = await import('../infra/db');
  closeDb = () => db.end();
  return supertest(app);
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeDb();
});

describe('GET /docs', () => {
  it('does not serve the API documentation on a deployed server', async () => {
    const request = await appWith('production');
    for (const path of ['/docs', '/docs/', '/docs/swagger-ui-init.js']) {
      const res = await request.get(path);
      expect(res.status, path).toBe(404);
      expect(res.text, path).not.toContain('Gymdesk API');
    }
  });

  it('serves it on a developer machine', async () => {
    const request = await appWith('development');
    const res = await request.get('/docs/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Gymdesk API');
  });
});
