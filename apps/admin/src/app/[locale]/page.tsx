import { notFound, redirect } from 'next/navigation';
import { localizedHomePath } from '@/lib/rootRedirect';

// #4473: the locale root renders nothing of its own. `proxy.ts` already
// redirects `/` and `/{locale}` to Home before this is reached; this is the
// fallback for anything that renders the route without passing through it.
// Only a supported locale is redirected: the segment can be anything (Clerk
// answers a signed-out non-document request by rewriting to `/clerk_<ts>`,
// which lands here), and that stays a 404, never a redirect to `/<it>/home`.
export default async function LocaleRootPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const home = localizedHomePath(`/${locale}`);
  if (!home) notFound();
  redirect(home);
}
