import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

/** #3731: a Calendar section tab renders only while its own flag is on. */
export default function Layout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey="calendar.operating_hours">{children}</FeatureRouteGuard>;
}
