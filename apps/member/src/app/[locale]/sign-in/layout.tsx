import type { Metadata } from 'next';

// #4452: no Smart App Banner here (`lib/appBanner.ts`' excluded pages). The
// locale layout's `itunes` is inherited by every page, and a child segment's
// `null` is how Next drops it for this one.
export const metadata: Metadata = { itunes: null };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
