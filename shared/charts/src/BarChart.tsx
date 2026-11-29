'use client';

import { type CSSProperties, useCallback } from 'react';
import { EChartCanvas } from './EChartCanvas';
import { type ChartTheme } from './chartTheme';
import { type BarChartInput, type ChartBar, type ChartBarGroup, barChartOption } from './barChartOption';

/**
 * #3574 — **BarChart**, the layer's second chart type: categorical bars with the
 * exact value printed above each one. Props in, `EChartCanvas` out, like `LineChart`.
 */
export function BarChart({ bars, groups, height, ariaLabel, yRange, valueAxisFormatter, labelPosition, style }: {
  bars: ChartBar[];
  /** #3600 — side-by-side series per category, with a legend. */
  groups?: ChartBarGroup[];
  height?: number;
  ariaLabel?: string;
  yRange?: BarChartInput['yRange'];
  valueAxisFormatter?: (value: number) => string;
  labelPosition?: BarChartInput['labelPosition'];
  style?: CSSProperties;
}) {
  const build = useCallback(
    (theme: ChartTheme) => barChartOption({ bars, groups, yRange, valueAxisFormatter, labelPosition }, theme),
    [JSON.stringify(bars), JSON.stringify(groups), JSON.stringify(yRange), valueAxisFormatter, labelPosition],
  );
  return <EChartCanvas build={build} height={height} ariaLabel={ariaLabel} style={style} />;
}
