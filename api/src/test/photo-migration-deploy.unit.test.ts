// #4842 — every API deploy, `dev` and `pro`, moves the stored photos by itself: once the new
// API answers, without printing anybody's name, and without failing the deploy.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DEPLOY = readFileSync(join(__dirname, '..', '..', '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
const COMMAND = 'podman exec fitness-api node dist/scripts/migrate-person-photo-keys.js';

describe('deploy.yml migrates the stored photos', () => {
  const at = DEPLOY.indexOf(COMMAND);
  const line = DEPLOY.slice(at).split('\n')[0];

  it('runs it for real after the health check, outside any condition', () => {
    expect(at).toBeGreaterThan(DEPLOY.indexOf('echo "Health check OK"'));
    expect(line).toContain(' --execute ');
    expect(DEPLOY).toMatch(/\n {12}timeout \d+ podman exec fitness-api node dist\/scripts\/migrate-person-photo-keys\.js/);
  });

  it('keeps names out of the public log, leaves orphans alone and only warns on failure', () => {
    expect(line).toContain(' --no-keys ');
    expect(line).not.toContain('--delete-orphans');
    expect(DEPLOY.slice(at)).toMatch(/\|\| \\\n\s+echo "::warning title=Photo migration incomplete::/);
  });
});
