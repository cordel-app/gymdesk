'use client';

import { type CSSProperties, useCallback } from 'react';
import { EChartCanvas } from './EChartCanvas';
import { type ChartTheme } from './chartTheme';
import { type ChartSlice, donutChartOption } from './donutChartOption';

/**
 * #4217 stage 2 — **DonutChart**: a ring of slices, each a share of the whole the
 * page hands in. Props in, `EChartCanvas` out, like `LineChart` and `BarChart`.
 */
export function DonutChart({ slices, height, ariaLabel, style }: {
  slices: ChartSlice[];
  height?: number;
  ariaLabel?: string;
  style?: CSSProperties;
}) {
  const build = useCallback(
    (theme: ChartTheme) => donutChartOption({ slices }, theme),
    [JSON.stringify(slices)],
  );
  return <EChartCanvas build={build} height={height} ariaLabel={ariaLabel} style={style} />;
}
