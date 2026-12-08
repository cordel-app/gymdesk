import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4050 — initializing a gym's Cloudflare storage from Cordel → Gyms writes
// storage_folder_prefix, and every upload control reads it from the global
// GymContext's activeGym (gymStorageBlock()). The success path must therefore
// reload that context, not only the page's own list, and the failure path
// must not. No component-test infra exists for apps/admin, so the handler is
// pinned by scanning the page source.

const PAGE_PATH = join(__dirname, '..', 'app', '[locale]', 'system', 'gyms', 'page.tsx');

function handlerSource(): string {
  const src = readFileSync(PAGE_PATH, 'utf8');
  const start = src.indexOf('async function handleInitializeStorage');
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end);
}

describe('Cordel → Gyms storage initialization (#4050)', () => {
  it('refreshes the GymContext after the initialize request succeeds', () => {
    const body = handlerSource();
    const [tryBlock] = body.split('} catch');
    const request = tryBlock.indexOf('/storage/initialize');
    const load = tryBlock.indexOf('await load()');
    const refresh = tryBlock.indexOf('await refreshGyms()');
    expect(request).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(request);
    expect(refresh).toBeGreaterThan(request);
  });

  it('does not refresh the context on a failed initialization', () => {
    const catchBlock = handlerSource().split('} catch')[1] ?? '';
    expect(catchBlock).not.toContain('refreshGyms');
  });
});
