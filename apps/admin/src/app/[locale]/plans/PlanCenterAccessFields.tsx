'use client';

import { Fragment } from 'react';
import { PHYSICAL_CENTER_ACCESS_MODES, type PhysicalCenterAccessMode } from './planProfile';

/**
 * #3884: a physical plan's center applicability — All centers, Only Member
 * Default Center, Specific centers (with the centers to check). One rendering
 * for the create form and the Centers section editor; it decides nothing and
 * resolves no locale key (the page hands in `t`).
 */
export function PlanCenterAccessFields({
  idPrefix,
  mode,
  onModeChange,
  centerIds,
  onCenterIdsChange,
  centers,
  t,
}: {
  idPrefix: string;
  mode: string;
  onModeChange: (mode: PhysicalCenterAccessMode) => void;
  centerIds: number[];
  onCenterIdsChange: (ids: number[]) => void;
  centers: { id: number; name: string }[];
  t: (key: string) => string;
}) {
  return (
    <>
      {PHYSICAL_CENTER_ACCESS_MODES.map((m) => (
        <Fragment key={m}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 0' }}>
            <input
              type="radio"
              name={`${idPrefix}_center_mode`}
              id={`${idPrefix}_center_mode_${m}`}
              checked={mode === m}
              onChange={() => onModeChange(m)}
            />
            <label htmlFor={`${idPrefix}_center_mode_${m}`} style={{ fontSize: 13, cursor: 'pointer' }}>
              <strong>{t(`plans.center_mode_${m}`)}</strong>
              <div style={{ opacity: 0.7 }}>{t(`plans.center_mode_${m}_help`)}</div>
            </label>
          </div>
          {m === 'specific_centers' && mode === 'specific_centers' && (
            <div style={{ paddingLeft: 24 }}>
              {centers.map((c) => (
                <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
                  <input
                    type="checkbox"
                    id={`${idPrefix}_center_${c.id}`}
                    checked={centerIds.includes(c.id)}
                    onChange={(e) => onCenterIdsChange(
                      e.target.checked ? [...centerIds, c.id] : centerIds.filter((id) => id !== c.id),
                    )}
                  />
                  <label htmlFor={`${idPrefix}_center_${c.id}`} style={{ fontSize: 13, cursor: 'pointer' }}>{c.name}</label>
                </div>
              ))}
            </div>
          )}
        </Fragment>
      ))}
    </>
  );
}
