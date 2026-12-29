import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

// #4833: the URL is refused with the sidebar entry when its flag or its group's is off.
export default function ExpensesLayout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey="finance.expenses.expenses">{children}</FeatureRouteGuard>;
}
