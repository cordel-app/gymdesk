import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

/** #4833 stage 4: this tab renders only while its own flag, and its section's, are on. */
export default function RecurringExpensesLayout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey="finance.expenses.expenses.recurring">{children}</FeatureRouteGuard>;
}
