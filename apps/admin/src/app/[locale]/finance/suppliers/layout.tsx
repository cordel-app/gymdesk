import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

// #4828: the URL is refused with the sidebar entry when its flag or its group's is off.
export default function SuppliersLayout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey="finance.expenses.suppliers">{children}</FeatureRouteGuard>;
}
