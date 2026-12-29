import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

/** #4840: this tab renders only while its own flag is on. */
export default function Layout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey="organization.staff.assigned_members">{children}</FeatureRouteGuard>;
}
