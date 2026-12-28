import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

// #4828: the URL is refused with the sidebar entry when its flag or its group's is off.
export default function BillingEventsLayout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey="payments.billing_events">{children}</FeatureRouteGuard>;
}
