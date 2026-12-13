import React from 'react';
import { primaryActionColors } from '@/components/ui';
import { INTENSITY_STOPS, intensityFormValue, intensitySliderValue } from './activityProfile';

/**
 * #3738: the Activity form's Intensity control — a horizontal slider over six
 * stops (`N/A`, 1–5), the chosen one shown beside it and every stop labelled
 * under the track. The value is the form's string (`''` for N/A).
 */
export function IntensitySlider({
  id, value, onChange, naLabel, ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  naLabel: string;
  ariaLabel: string;
}) {
  const stop = intensitySliderValue(value);
  const text = (s: number) => (s === 0 ? naLabel : String(s));
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <input
          id={id}
          type="range"
          min={0}
          max={INTENSITY_STOPS.length - 1}
          step={1}
          value={stop}
          onChange={(e) => onChange(intensityFormValue(parseInt(e.target.value, 10)))}
          aria-label={ariaLabel}
          aria-valuetext={text(stop)}
          style={{ flex: 1, accentColor: primaryActionColors.background as string, cursor: 'pointer' }}
        />
        <span style={{ minWidth: 32, textAlign: 'right', fontSize: 14, fontWeight: 600, color: 'var(--gd-color-body, #333)' }}>{text(stop)}</span>
      </div>
      <div aria-hidden style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--gd-text-muted, #888)', marginRight: 42 }}>
        {INTENSITY_STOPS.map((s) => <span key={s}>{text(s)}</span>)}
      </div>
    </div>
  );
}
