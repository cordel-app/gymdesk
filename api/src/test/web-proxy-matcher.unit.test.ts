// Next buffers the body of every request that goes through `src/proxy.ts` and silently cuts
// it at 10 MB; an exercise video is up to 50 MB by default. So the matcher must leave the
// API relay out, and nothing else: everything it skips is unprotected and not localized.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

describe.each(['admin', 'member'])('the %s app proxy matcher', (app) => {
  const source = readFileSync(join(__dirname, '../../../apps', app, 'src/proxy.ts'), 'utf8');
  const block = /matcher:\s*\[([\s\S]*?)\n\s*\],/.exec(source)![1];
  const patterns = [...block.matchAll(/^\s*'([^']+)',$/gm)]
    .map((m) => m[1].replace(/\\\\/g, '\\'))
    .filter((p) => !p.includes(':path*'))
    .map((p) => new RegExp(`^${p}$`));
  const runs = (path: string) => patterns.some((p) => p.test(path));

  it('leaves the API relay out', () => {
    expect(patterns).toHaveLength(2);
    expect(runs('/api/proxy/exercises/1/video/male')).toBe(false);
    expect(runs('/api/proxy/themes/1/logo.png')).toBe(false);
  });

  it.each(['/', '/en', '/es/home', '/ca/payment/success', '/api/webhooks/clerk', '/api/proxyish', '/api/other/proxy/x'])(
    'still runs on %s', (path) => expect(runs(path)).toBe(true));
});
