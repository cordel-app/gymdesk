import type { ReactNode } from 'react';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';
import { TAX_COMPLIANCE_FEATURE_KEY } from './taxComplianceView';

/** #3731 stage 3: Tax & Compliance renders only while its own flag is on. */
export default function Layout({ children }: { children: ReactNode }) {
  return <FeatureRouteGuard featureKey={TAX_COMPLIANCE_FEATURE_KEY}>{children}</FeatureRouteGuard>;
}
