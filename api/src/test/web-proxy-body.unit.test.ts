// Both web apps relay every API call through `/api/proxy`, before anybody is identified. The body
// must be passed on as it arrives: held in memory first, a few large uploads would fill the process.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const MB = 1024 * 1024;

let api: Server;
let received = 0;

beforeAll(async () => {
  api = createServer((req, res) => {
    if (req.url === '/refused') {
      // As the API does with a signed-out caller: it answers without reading the body.
      res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"Unauthorized"}');
      return;
    }
    received = 0;
    req.on('data', (chunk) => { received += chunk.length; });
    req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ received })));
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  process.env.CORDEL_FITNESS_API_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(() => { api.closeAllConnections(); api.close(); });

/** A body of `mb` megabytes that records how much of it has been asked for. */
function upload(mb: number) {
  const state = { produced: 0 };
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((r) => setTimeout(r, 1));
      if (state.produced >= mb) return controller.close();
      state.produced += 1;
      controller.enqueue(new Uint8Array(MB));
    },
  });
  return { state, stream };
}

describe.each(['admin', 'member'])('the %s app API relay', (app) => {
  // A variable path: the apps are outside this package's TypeScript project.
  const load = () => import(/* @vite-ignore */ join(__dirname, '../../../apps', app, 'src/app/api/proxy/[...path]/route.ts'));
  const post = async (path: string, body?: ReadableStream<Uint8Array> | string) => {
    const { POST } = await load();
    const { NextRequest } = await import(/* @vite-ignore */ 'next/server' as string);
    const req = new NextRequest(`http://app.test/api/proxy/${path}`, {
      method: 'POST', body, headers: { 'content-type': 'application/json' }, ...(body ? { duplex: 'half' } : {}),
    });
    return POST(req, { params: Promise.resolve({ path: [path] }) }) as Promise<Response>;
  };

  it('delivers a large body whole', async () => {
    const res = await post('accepted', upload(30).stream);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: 30 * MB });
  });

  it('passes a refusal on without collecting the whole body', async () => {
    const { state, stream } = upload(200);
    const res = await post('refused', stream);
    expect(res.status).toBe(401);
    expect(state.produced).toBeLessThan(100);
  });

  it('delivers a request with a small body, or with none', async () => {
    expect(await (await post('accepted', '{"a":1}')).json()).toEqual({ received: 7 });
    expect(await (await post('accepted')).json()).toEqual({ received: 0 });
  });
});
