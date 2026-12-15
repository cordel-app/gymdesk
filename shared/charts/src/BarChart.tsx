'use client';

import { type CSSProperties, useCallback } from 'react';
import { EChartCanvas } from './EChartCanvas';
import { type ChartTheme } from './chartTheme';
import { type BarChartInput, type ChartBar, type ChartBarGroup, barChartOption } from './barChartOption';

/**
 * #3574 — **BarChart**, the layer's second chart type: categorical bars with the
 * exact value printed above each one. Props in, `EChartCanvas` out, like `LineChart`.
 */
export function BarChart({
  bars, groups, height, ariaLabel, yRange, valueAxisFormatter, labelPosition, line, barsName, xMarker, showValueLabels, style, onBarClick,
}: {
  bars: ChartBar[];
  /** #3600 — side-by-side series per category, with a legend. */
  groups?: ChartBarGroup[];
  height?: number;
  ariaLabel?: string;
  yRange?: BarChartInput['yRange'];
  valueAxisFormatter?: (value: number) => string;
  labelPosition?: BarChartInput['labelPosition'];
  /** #4217 stage 2 — a line over the bars. */
  line?: BarChartInput['line'];
  barsName?: string;
  xMarker?: BarChartInput['xMarker'];
  showValueLabels?: boolean;
  style?: CSSProperties;
  /** #4453 — called with the index of a clicked bar marked `clickable`. */
  onBarClick?: (index: number) => void;
}) {
  const build = useCallback(
    (theme: ChartTheme) => barChartOption(
      { bars, groups, yRange, valueAxisFormatter, labelPosition, line, barsName, xMarker, showValueLabels }, theme,
    ),
    [
      JSON.stringify(bars), JSON.stringify(groups), JSON.stringify(yRange), valueAxisFormatter, labelPosition,
      JSON.stringify(line), barsName, JSON.stringify(xMarker), showValueLabels,
    ],
  );
  return <EChartCanvas build={build} height={height} ariaLabel={ariaLabel} style={style} onPointClick={onBarClick} />;
}
