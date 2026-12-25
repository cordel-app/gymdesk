import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Mirrors tsconfig's "@/*" → "./src/*" so tests can import modules that use the
// alias, as apps/admin/vitest.config.ts does, and compiles their JSX with the
// automatic runtime (tsconfig's "preserve" is Next's, not a test's). Existing
// tests use relative imports and are unaffected (#4536 stage 2).
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  oxc: { jsx: { runtime: 'automatic' } },
  // next-intl is ESM and imports `next/server` without an extension, which only
  // resolves when Vite, not Node, loads it.
  test: { server: { deps: { inline: ['next-intl'] } } },
});
