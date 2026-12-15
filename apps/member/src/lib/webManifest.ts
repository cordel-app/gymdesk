/**
 * #4452 — the PWA manifest, served by `app/api/manifest/route.ts` (reached at
 * `/manifest.json` through the rewrite in `next.config.js`). It was a static
 * file until the app banner needed `related_applications`, whose Play package
 * id is configuration (`NEXT_PUBLIC_MOBILE_PLAY_STORE_URL`), never a literal.
 * Pure: no configured listing, no `related_applications`.
 */

import { playStorePackageId } from './appBanner';

export function webManifest(playStoreUrl: string | null | undefined): Record<string, unknown> {
  const manifest: Record<string, unknown> = {
    name: 'Cordel Fitness',
    short_name: 'Cordel Fitness',
    description: 'Your gym, in your pocket.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#18181b',
    theme_color: '#18181b',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  const id = playStorePackageId(playStoreUrl);
  if (id) {
    manifest.related_applications = [
      { platform: 'play', url: (playStoreUrl as string).trim(), id },
    ];
  }
  return manifest;
}
