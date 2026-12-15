/**
 * #4452 — `GET /manifest.json`, reached through the rewrite in `next.config.js`.
 * What it says is `lib/webManifest.ts`'; this file is the route and decides
 * nothing. It is dynamic because `related_applications` comes from the
 * deployment's Play listing (`NEXT_PUBLIC_MOBILE_PLAY_STORE_URL`).
 */

import { webManifest } from '@/lib/webManifest';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(JSON.stringify(webManifest(process.env.NEXT_PUBLIC_MOBILE_PLAY_STORE_URL)), {
    status: 200,
    headers: {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
}
