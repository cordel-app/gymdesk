// The payment page runs one third-party script, MONEI's, which cannot be pinned with an
// SRI hash. What stands in for the pin: a daily comparison with the reviewed copy, and a
// policy that leaves a tampered script nowhere to send what it reads.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';

const ROOT = join(__dirname, '..', '..', '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const load = () => import(pathToFileURL(join(ROOT, '.github', 'scripts', 'check-monei-js.mjs')).href);

describe('the daily monei.js comparison', () => {
  const V1 = 'fetch("https://api.monei.com/v1")';

  it('says nothing while the script is the reviewed one', async () => {
    const { describeScript, changeReport } = await load();
    expect(changeReport({ reviewed: '2026-12-22', ...describeScript(V1) }, describeScript(V1))).toBeNull();
  });

  it('reports any change, and names a host that was not there before', async () => {
    const { describeScript, changeReport } = await load();
    const reviewed = { reviewed: '2026-12-22', ...describeScript(V1) };
    expect(changeReport(reviewed, describeScript(`${V1} `))).toContain('did not before: none');
    expect(changeReport(reviewed, describeScript(`${V1};new WebSocket("wss://EVIL.example/x")`)))
      .toContain('did not before: wss://evil.example');
  });

  it('watches the script the page loads, and the page loads no other from outside', () => {
    const external = ['checkout.html', 'error.html'].flatMap((f) =>
      [...read('apps', 'payment', f).matchAll(/<script[^>]*\ssrc="(https?:[^"]+)"/g)].map((m) => m[1]));
    expect(new Set(external)).toEqual(new Set([JSON.parse(read('apps', 'payment', 'monei-js.json')).url]));
  });
});

describe("the page's Content-Security-Policy", () => {
  const policy = Object.fromEntries(
    read('apps', 'payment', 'templates', 'default.conf.template')
      .match(/^\s*add_header Content-Security-Policy "([^"]+)"/m)![1]
      .split(';').map((d) => d.trim()).filter(Boolean)
      .map((d) => [d.split(' ')[0], d.split(' ').slice(1)]),
  );

  it('closes the directives that do not fall back to default-src', () => {
    expect(policy['form-action']).toEqual(["'self'"]);
    expect(policy['base-uri']).toEqual(["'none'"]);
    expect(policy['frame-ancestors']).toEqual(["'self'"]);
  });

  it('lets scripts load from, and data go to, this host and MONEI only', () => {
    for (const name of ['default-src', 'script-src', 'connect-src', 'img-src', 'frame-src']) {
      for (const source of policy[name]) {
        expect(source, name).toMatch(/^('self'|data:|https:\/\/([a-z*]+\.)?monei\.com)$/);
      }
    }
    expect(policy['script-src']).not.toContain("'unsafe-inline'");
  });
});
