// infra/runner/pro-job-filter.sh decides which jobs a PRO runner accepts. The real script is
// run here with the variables the runner gives it.
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const FILTER = join(ROOT, 'infra', 'runner', 'pro-job-filter.sh');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const MAIN = 'refs/heads/main';

const job = (over: Record<string, string> = {}, workflow = 'deploy.yml', ref = MAIN) => ({
  GITHUB_REPOSITORY: 'cordel-app/gymdesk',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: ref,
  GITHUB_WORKFLOW_REF: `cordel-app/gymdesk/.github/workflows/${workflow}@${ref}`,
  ...over,
});
const run = (env: Record<string, string>) => {
  const { status, stdout } = spawnSync('bash', ['-e', FILTER], { env, encoding: 'utf8' });
  return { status, stdout };
};

const allowed = readFileSync(FILTER, 'utf8').match(/ALLOWED_WORKFLOWS='([^']*)'/)![1].trim().split(/\s+/);
/** The workflows with a self-hosted job that is, or can be asked to be, on a PRO runner. */
const reachingPro = readdirSync(WORKFLOWS).filter((file) => readFileSync(join(WORKFLOWS, file), 'utf8')
  .split('\n').some((l) => /^\s*runs-on:.*self-hosted/.test(l) && /\bpro\b|inputs\.environment/.test(l)));

describe('PRO job filter', () => {
  it('lists exactly the workflows that use a PRO runner', () => {
    expect([...allowed].sort()).toEqual(reachingPro.sort());
  });

  it.each(allowed)('accepts %s dispatched from main', (workflow) => {
    expect(run(job({}, workflow)).status).toBe(0);
  });

  it.each([
    ['a branch', job({}, 'deploy.yml', 'refs/heads/feature')],
    ['a tag named main', job({}, 'deploy.yml', 'refs/tags/main')],
    ['a branch whose name starts like main', job({}, 'deploy.yml', 'refs/heads/main-2')],
    ['a workflow file that is not from main', job({ GITHUB_WORKFLOW_REF: 'cordel-app/gymdesk/.github/workflows/deploy.yml@refs/heads/feature' })],
    ['a workflow outside the list', job({}, 'other.yml')],
    ['a push', job({ GITHUB_EVENT_NAME: 'push' })],
    ['a pull request target', job({ GITHUB_EVENT_NAME: 'pull_request_target' })],
    ['another repository', job({ GITHUB_REPOSITORY: 'someone/gymdesk' })],
    ['a job with no data', {}],
  ])('refuses %s', (_name, env) => {
    const { status, stdout } = run(env as Record<string, string>);
    expect(status).toBe(1);
    expect(stdout).toContain('Refused by the PRO job filter');
  });

  // The worker is played by a copy of bash under its name, which would go on to an
  // `if: always()` step whatever the filter answers. Needs /proc, so Linux only (CI).
  it.skipIf(!existsSync('/proc/self/exe'))('stops the worker, so no later step of a refused job runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pro-job-filter-'));
    try {
      const worker = join(dir, 'Runner.Worker');
      copyFileSync('/bin/bash', worker);
      const steps = join(dir, 'steps.sh');
      writeFileSync(steps, `bash -e '${FILTER}'\necho 'always step ran'\n`);
      const play = (env: Record<string, string>) =>
        spawnSync(worker, [steps], { env: { PATH: '/usr/bin:/bin', GITHUB_RUN_ID: '1', ...env }, encoding: 'utf8' });

      const refused = play(job({}, 'deploy.yml', 'refs/heads/feature'));
      expect(refused.signal).toBe('SIGKILL');
      expect(refused.stdout).toContain('Refused by the PRO job filter');
      expect(refused.stdout).not.toContain('always step ran');
      expect(play(job()).stdout).toContain('always step ran');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
});
