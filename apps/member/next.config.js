const createNextIntlPlugin = require('next-intl/plugin');

const withNextIntl = createNextIntlPlugin('./src/i18n.ts');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  // `next dev` would write its own instructions for coding agents to an AGENTS.md here.
  // This repository's are in CLAUDE.md.
  agentRules: false,
  experimental: { agentUpgrade: false, agentFeedback: false },
  // The same list is in both apps' configs. No HSTS preload and no full
  // Content-Security-Policy: see docs/constraints/platform.md.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'" },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=15552000' },
        ],
      },
      {
        // What the API answers is data, never a page: an SVG logo opened directly runs nothing. Set here
        // because the rule above replaces a policy the API or the proxy route sends.
        source: '/api/proxy/:path*',
        headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox; frame-ancestors 'self'" }],
      },
    ];
  },
  // `next build` type checks the tests too since Next 16, and some of them import API
  // code that is not in the Docker image. CI's `tsc` still checks them.
  typescript: { tsconfigPath: 'tsconfig.build.json' },
  // #1037 stage 4 — `@gymdesk/charts` ships TypeScript source (an internal
  // workspace package), so Next compiles it with the app rather than consuming a
  // build step the repository does not have.
  transpilePackages: ['@gymdesk/charts'],
  outputFileTracingIncludes: {
    '/**': ['./locales/**'],
  },
  // #1076 (mobile app WP4) — the two site-association files iOS and Android
  // fetch to decide whether this domain may open the app. They are **rewrites**
  // and not redirects: Apple refuses an association file reached through one,
  // and a rewrite is internal, so the `200` stays on the canonical path. The
  // route handlers serving them live under `app/api/well-known/` because a
  // directory beginning with a dot is not a path the app router is guaranteed
  // to publish, and `assetlinks.json`'s extension belongs to the URL rather
  // than to a route-handler folder name.
  //
  // `src/proxy.ts` never runs on either path — its matcher excludes
  // anything containing a dot, which both `.well-known` paths do
  // (`api/src/test/mobile-app-links.unit.test.ts` asserts that, since the
  // exclusion is what keeps Clerk and the locale redirect off a file Apple
  // fetches with no session and no language).
  async rewrites() {
    return [
      {
        source: '/.well-known/apple-app-site-association',
        destination: '/api/well-known/apple-app-site-association',
      },
      { source: '/.well-known/assetlinks.json', destination: '/api/well-known/assetlinks' },
      // #4452 — the PWA manifest is built from configuration (the Play listing
      // for `related_applications`), so it is a route rather than a public file.
      { source: '/manifest.json', destination: '/api/manifest' },
    ];
  },
};

module.exports = withNextIntl(nextConfig);
