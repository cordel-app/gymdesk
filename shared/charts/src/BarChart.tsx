'use client';

import { type CSSProperties, useCallback } from 'react';
import { EChartCanvas } from './EChartCanvas';
import { type ChartTheme } from './chartTheme';
import { type BarChartInput, type ChartBar, barChartOption } from './barChartOption';

/**
 * #3574 — **BarChart**, the layer's second chart type: categorical bars with the
 * exact value printed above each one. Props in, `EChartCanvas` out, like `LineChart`.
 */
export function BarChart({ bars, height, ariaLabel, yRange, valueAxisFormatter, style }: {
  bars: ChartBar[];
  height?: number;
  ariaLabel?: string;
  yRange?: BarChartInput['yRange'];
  valueAxisFormatter?: (value: number) => string;
  style?: CSSProperties;
}) {
  const build = useCallback(
    (theme: ChartTheme) => barChartOption({ bars, yRange, valueAxisFormatter }, theme),
    [JSON.stringify(bars), JSON.stringify(yRange), valueAxisFormatter],
  );
  return <EChartCanvas build={build} height={height} ariaLabel={ariaLabel} style={style} />;
}
