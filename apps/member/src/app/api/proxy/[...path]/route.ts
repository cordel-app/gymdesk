// Node runtime (not edge): edge fetch only allows ports 80/443, backend runs on 3000
import { NextRequest, NextResponse } from 'next/server';

const BACKEND_URL = process.env.CORDEL_FITNESS_API_URL!;

// the API's global limit answers 429 with `RateLimit-*` / `Retry-After`;
// the proxy used to drop them, so a browser could not tell how much of the
// budget was spent or when it came back.
const FORWARDED_RESPONSE_HEADERS = ['ratelimit', 'ratelimit-policy', 'retry-after'];

function responseHeaders(res: Response): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': res.headers.get('Content-Type') ?? 'application/json',
  };
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = res.headers.get(name);
    if (value) headers[name] = value;
  }
  return headers;
}

async function handler(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const url = `${BACKEND_URL}/${path.join('/')}${req.nextUrl.search}`;

  const headers: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    if (['authorization', 'x-gym-id', 'x-center-id', 'x-impersonate-as', 'x-member-mode', 'x-locale', 'x-mobile-app-id', 'content-type'].includes(key.toLowerCase())) {
      headers[key] = value;
    }
  });

  // The body is passed on as it arrives, byte for byte, and never held here: this route runs
  // before anybody is identified, and each API route has its own size limit.
  const body = req.method !== 'GET' && req.method !== 'HEAD' ? req.body : undefined;

  try {
    const res = await fetch(url, { method: req.method, headers, body, duplex: 'half' } as RequestInit);
    // #830: bytes, never `res.text()` — the same defect the Admin proxy carried.
    // `GET /themes/:id/logo` answers raw image bytes, which is how the TopBar
    // renders the logo of a theme that still keeps it as a blob (a Base Theme),
    // and a UTF-8 decode turns every such byte into U+FFFD: the response still
    // looks like an image and the browser still cannot decode it.
    const resBody = res.status === 204 ? null : await res.arrayBuffer();

    return new NextResponse(resBody, {
      status: res.status,
      headers: responseHeaders(res),
    });
  } catch (err) {
    // Path and query are caller-controlled: strip line breaks so they can't forge log entries.
    console.error('Proxy error for %s:', url.replace(/[\r\n]/g, ''), err);
    return NextResponse.json({ error: 'Backend unreachable' }, { status: 502 });
  }
}

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
export const PATCH = handler;
