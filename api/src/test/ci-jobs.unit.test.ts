// ci.yml runs only the jobs a pull request can break. A wrong "not needed" here is a
// failure nobody sees until the nightly run, so the rules and the final gate are tested.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';

const ROOT = join(__dirname, '..', '..', '..');
const load = () => import(pathToFileURL(join(ROOT, '.github', 'scripts', 'ci-jobs.mjs')).href);
const ALL = ['api', 'admin', 'payment'];

describe('jobsFor', () => {
  it.each([
    ['an API change', ['api/src/api/members.ts'], ['api']],
    ['a migration', ['api/src/infra/migrations/586_x.js'], ['api']],
    ['an API integration test', ['api/src/test/members.test.ts'], ['api']],
    ['an API unit test', ['api/src/test/x.unit.test.ts'], []],
    ['the API test setup', ['api/src/test/setup.ts'], ['api']],
    ['an admin change', ['apps/admin/src/app/page.tsx', 'docs/changelog.md'], ['admin']],
    ['the shared charts', ['shared/charts/src/index.ts'], ['admin']],
    ['the payment page', ['apps/payment/js/checkout.js'], ['payment']],
    ['the Members App and the shell', ['apps/member/src/a.ts', 'apps/mobile/b.json'], []],
    ['docs and routines', ['docs/rules.md', 'CLAUDE.md', 'skills/routines/x.md'], []],
    ['another workflow', ['.github/workflows/deploy.yml'], []],
    ['a full-stack change', ['api/src/a.ts', 'apps/admin/b.ts'], ['api', 'admin']],
    ['the lockfile', ['package-lock.json'], ALL],
    ['ci.yml itself', ['.github/workflows/ci.yml'], ALL],
    ['this selector', ['.github/scripts/ci-jobs.mjs'], ALL],
    ['a folder no rule names, beside docs', ['docs/a.md', 'newthing/a.ts'], ALL],
    ['no file list', [], ALL],
  ])('%s', async (_name, files, expected) => {
    expect((await load()).jobsFor(files)).toEqual(expected);
  });
});

describe('gateFailures', () => {
  const ok = { result: 'success' };
  const needs = (over: object, outputs = { api: 'false', admin: 'true', payment: 'false' }) => ({
    select: { result: 'success', outputs },
    unit: ok, api: { result: 'skipped' }, admin: ok, payment: { result: 'skipped' }, ...over,
  });

  it('passes when the needed jobs are green and the others were skipped', async () => {
    expect((await load()).gateFailures(needs({}))).toEqual([]);
  });

  it.each([
    ['a needed job failed', { admin: { result: 'failure' } }],
    ['a needed job was cancelled', { admin: { result: 'cancelled' } }],
    ['a needed job was skipped', { admin: { result: 'skipped' } }],
    ['the unit tests failed', { unit: { result: 'failure' } }],
    ['the unit tests were skipped', { unit: { result: 'skipped' } }],
    ['the selector failed, which skips every other job', { select: { result: 'failure', outputs: {} } }],
    ['a job is missing', { api: undefined }],
  ])('fails when %s', async (_name, over) => {
    expect((await load()).gateFailures(needs(over))).not.toEqual([]);
  });

  it('fails when the selector gave no answer for a skipped job', async () => {
    expect((await load()).gateFailures(needs({}, {} as never))).not.toEqual([]);
  });
});

describe('what the rules assume', () => {
  it('every folder a rule names exists', () => {
    for (const dir of ['api', 'apps/admin', 'apps/member', 'apps/mobile', 'apps/payment', 'shared', 'docs', 'skills', 'infra']) {
      expect(existsSync(join(ROOT, dir)), dir).toBe(true);
    }
  });

  // The integration tests are skipped when only a frontend or the docs change, so one that
  // reads those files would stop guarding them. Such a test is a `*.unit.test.ts`.
  it('no integration test reads files outside api/', () => {
    const offenders = readdirSync(__dirname)
      .filter((f) => f.endsWith('.test.ts') && !f.endsWith('.unit.test.ts'))
      .filter((f) => {
        const code = readFileSync(join(__dirname, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
        return /(\.\.\/){3}|(['"`]\.\.['"`]\s*,\s*){3}/.test(code);
      });
    expect(offenders).toEqual([]);
  });
});
