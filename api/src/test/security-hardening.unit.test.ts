// Protections that nothing else would notice losing: a workflow with no `permissions`, an
// outside action that can change under us, and the web apps' response headers. In the API
// suite because CI always runs its unit tests.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..', '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const workflows = readdirSync(WORKFLOWS)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((name) => ({ name, text: readFileSync(join(WORKFLOWS, name), 'utf8') }));

describe('GitHub workflows', () => {
  it('each say which repository permissions they need', () => {
    expect(workflows.filter(({ text }) => !/^\s*permissions:/m.test(text)).map((w) => w.name)).toEqual([]);
  });

  it('pin every action from outside GitHub and Docker to a commit', () => {
    const loose = workflows.flatMap(({ name, text }) =>
      [...text.matchAll(/^\s*(?:- )?uses:\s*([^\s#]+)/gm)]
        .map((m) => m[1])
        .filter((action) => !/^(actions|github|docker)\//.test(action) && !action.startsWith('./'))
        .filter((action) => !/@[0-9a-f]{40}$/.test(action))
        .map((action) => `${name}: ${action}`));
    expect(loose).toEqual([]);
  });
});

describe.each(['admin', 'member'])('the %s app', (app) => {
  it('sends the protective headers on every path', async () => {
    // Only `headers()` is needed; the plugin wrapping the config wants the app's own folder.
    const source = readFileSync(join(ROOT, 'apps', app, 'next.config.js'), 'utf8');
    const module = { exports: {} as any };
    new Function('require', 'module', 'process', source)(() => () => (c: unknown) => c, module, { env: {} });
    const [rule, proxy, ...rest] = await module.exports.headers();
    expect(rest).toEqual([]);
    // Last, so it wins: what the API answers, an SVG logo included, runs nothing when opened as a page.
    expect(proxy.source).toBe('/api/proxy/:path*');
    expect(proxy.headers[0].key).toBe('Content-Security-Policy');
    expect(proxy.headers[0].value).toMatch(/default-src 'none'.*sandbox/);
    expect(rule.source).toBe('/:path*');
    const headers = Object.fromEntries(rule.headers.map((h: any) => [h.key, h.value]));
    expect(headers).toMatchObject({
      'X-Frame-Options': 'SAMEORIGIN',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'self'");
    expect(headers['Strict-Transport-Security']).toMatch(/^max-age=\d{7,}$/);
    expect(module.exports.poweredByHeader).toBe(false);
  });
});
