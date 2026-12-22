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
    ];
  },
  // `next build` type checks the tests too since Next 16, and some of them import API
  // code that is not in the Docker image. CI's `tsc` still checks them.
  typescript: { tsconfigPath: 'tsconfig.build.json' },
  // #1037 stage 4 — `@gymdesk/charts` ships TypeScript source (an internal
  // workspace package), so Next compiles it with the app rather than consuming a
  // build step the repository does not have.
  transpilePackages: ['@gymdesk/charts'],
  env: {
    TENANT: process.env.TENANT ?? '',
  },
  outputFileTracingIncludes: {
    '/**': ['./locales/**'],
  },
};

module.exports = withNextIntl(nextConfig);
