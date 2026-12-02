import React from 'react';
import { ACTIVITY_GENERAL_FIELDS, type ActivityGeneralField, type ActivityGeneralFieldSpec } from './activityProfile';

/**
 * #3738: the one grid both halves of the Activity card lay their General
 * fields out in (`ACTIVITY_GENERAL_FIELDS`). Presentational only — it decides
 * no field's contents, so a read-only cell cannot grow a control.
 */
export function ActivityGeneralLayout({
  renderField,
}: {
  renderField: (key: ActivityGeneralField, spec: ActivityGeneralFieldSpec) => React.ReactNode;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 12 }}>
      {ACTIVITY_GENERAL_FIELDS.map((spec) => (
        <div key={spec.key} style={spec.fullWidth ? { gridColumn: '1 / -1', minWidth: 0 } : { minWidth: 0 }}>
          {renderField(spec.key, spec)}
        </div>
      ))}
    </div>
  );
}
