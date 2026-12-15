/**
 * #3574 — the ECharts option a bar chart is drawn from, as a pure function of its
 * data and its resolved theme (the second chart type, after `lineChartOption.ts`).
 *
 * One series of categorical bars: each bar carries the label printed above it
 * and the tooltip lines, both already formatted by the page, so nothing here
 * resolves a locale key or formats a number. Every colour comes from the theme.
 */

import { type ChartTheme, seriesColor } from './chartTheme';
import { type ChartOption, tooltipHtml } from './lineChartOption';

export interface ChartBar {
  /** The category's name on the x-axis — already translated. */
  category: string;
  /** `null` draws no bar (nothing to measure), never a bar of 0. */
  value: number | null;
  /** Printed above the bar — the exact value with its unit, say `87 %`. */
  valueLabel?: string;
  /** The tooltip's first line. Defaults to the category. */
  label?: string;
  /**
   * #4453 — the bar can be clicked: its index is handed to `BarChart`'s
   * `onBarClick`. Only a bar marked so carries the index, so the overlaid line,
   * the background and a bar with nothing behind it never navigate.
   */
  clickable?: boolean;
}

/**
 * #3600 — one named series of a grouped bar chart. Every group's `bars` are indexed
 * like the input's `bars`, whose `category` names the x-axis slot they share.
 */
export interface ChartBarGroup {
  id: string;
  /** The legend entry — already translated. */
  name: string;
  /** A palette index, so a group keeps its colour whichever groups are drawn. */
  colorIndex?: number;
  /**
   * #4281 — `secondary` paints the group in the Theme's secondary colour, outlined in
   * its border, instead of a palette entry (`colorIndex` is then ignored).
   */
  appearance?: 'palette' | 'secondary';
  bars: ChartBar[];
}

/**
 * #4217 stage 2 — a line drawn over the bars, one value per category (indexed like
 * the bars), on the same value axis: a second measure of the same categories.
 */
export interface ChartBarLine {
  id: string;
  /** The legend entry — already translated. */
  name: string;
  colorIndex?: number;
  points: { value: number | null; valueLabel?: string; label?: string }[];
}

export interface BarChartInput {
  bars: ChartBar[];
  /** #3600 — several series side by side per category, with a legend. Overrides `bars`' values. */
  groups?: ChartBarGroup[] | null;
  /** Fixed bounds for the value axis (a percentage chart passes 0..100). */
  yRange?: { min?: number; max?: number } | null;
  /** Formats a value-axis tick. The page's. */
  valueAxisFormatter?: (value: number) => string;
  /**
   * #3576 — where each bar's value label sits: `top` (above the bar, the default) or
   * `insideTop` (inside the upper part of the bar, in the surface colour so it reads on the bar).
   */
  labelPosition?: 'top' | 'insideTop';
  /** #4217 stage 2 — a line over the bars; it gives the chart a legend. */
  line?: ChartBarLine | null;
  /** The legend entry of the bars when `line` is drawn (ignored with `groups`). */
  barsName?: string;
  /**
   * #4217 stage 2 — a vertical marker on one category, by its index — *Today* —
   * dashed in the text colour like `lineChartOption`'s `xMarker` (#3500).
   */
  xMarker?: { index: number; label?: string } | null;
  /** Whether each bar prints its value label. Defaults to `true`. */
  showValueLabels?: boolean;
}

/** Room above the plot for a labelled marker, as `lineChartOption` leaves it. */
const MARKER_LABEL_SPACE = 22;

export function barChartOption(input: BarChartInput, theme: ChartTheme): ChartOption {
  const groups: ChartBarGroup[] = input.groups && input.groups.length > 0
    ? input.groups
    : [{ id: 'bars', name: '', colorIndex: 0, bars: input.bars }];
  const grouped = !!(input.groups && input.groups.length > 0);
  const line = input.line ?? null;
  const withLegend = grouped || !!line;
  if (!grouped && line && input.barsName) groups[0] = { ...groups[0], name: input.barsName };
  const categories = (grouped ? groups[0].bars : input.bars).map((bar) => bar.category);
  const marker = input.xMarker && input.xMarker.index >= 0 && input.xMarker.index < categories.length
    ? input.xMarker : null;
  const markerSpace = marker?.label ? MARKER_LABEL_SPACE : 0;
  const showValueLabels = input.showValueLabels !== false;
  return {
    color: theme.series,
    backgroundColor: 'transparent',
    animation: true,
    textStyle: { color: theme.text },
    legend: withLegend
      ? {
          show: true, top: 0, itemWidth: 16, itemHeight: 8, itemGap: 12,
          textStyle: { color: theme.textMuted, fontSize: 11 },
          data: [...groups.map((g) => g.name), ...(line ? [line.name] : [])],
        }
      : undefined,
    grid: { left: 8, right: 14, top: (withLegend ? 40 : 24) + markerSpace, bottom: 6, containLabel: true },
    tooltip: {
      trigger: 'item',
      triggerOn: 'mousemove|click',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.surfaceBorder,
      textStyle: { color: theme.text, fontSize: 12 },
      formatter: (params: unknown) => {
        const data = (params as { data?: { tipLabel?: string; valueLabel?: string; tipHeading?: string } }).data;
        return data ? tooltipHtml({ heading: data.tipHeading, label: data.tipLabel, valueLabel: data.valueLabel }) : '';
      },
    },
    xAxis: {
      type: 'category',
      data: categories,
      axisLine: { lineStyle: { color: theme.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: theme.textMuted, fontSize: 11, interval: 0, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      ...(input.yRange?.min !== undefined ? { min: input.yRange.min } : {}),
      ...(input.yRange?.max !== undefined ? { max: input.yRange.max } : {}),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: theme.textMuted,
        fontSize: 11,
        formatter: input.valueAxisFormatter ? (value: number) => input.valueAxisFormatter!(Number(value)) : undefined,
      },
      splitLine: { show: true, lineStyle: { color: theme.axisLine, type: 'solid' } },
    },
    series: [...groups.map((group, index) => {
      const secondary = group.appearance === 'secondary';
      const color = secondary ? theme.secondary : seriesColor(theme, group.colorIndex ?? index);
      return {
        id: group.id,
        ...(withLegend ? { name: group.name } : {}),
        type: 'bar',
        barMaxWidth: grouped ? 28 : 48,
        itemStyle: secondary
          ? { color, borderRadius: [4, 4, 0, 0], borderColor: theme.secondaryBorder, borderWidth: 1 }
          : { color, borderRadius: [4, 4, 0, 0] },
        label: {
          show: showValueLabels,
          position: input.labelPosition === 'insideTop' ? 'insideTop' : 'top',
          color: input.labelPosition === 'insideTop' ? theme.surface : theme.text,
          fontSize: grouped ? 10 : 11,
          formatter: (params: unknown) => (params as { data?: { valueLabel?: string } }).data?.valueLabel ?? '',
        },
        data: group.bars.map((bar, barIndex) => ({
          value: bar.value,
          ...(bar.clickable ? { x: barIndex } : {}),
          valueLabel: bar.valueLabel,
          tipLabel: bar.label ?? bar.category,
          ...(withLegend ? { tipHeading: group.name } : {}),
        })),
        ...(index === 0 && marker
          ? {
              markLine: {
                silent: true,
                symbol: 'none',
                label: {
                  formatter: marker.label ?? '',
                  show: !!marker.label,
                  position: 'end',
                  distance: 8,
                  color: theme.text,
                  fontSize: 11,
                },
                // #3500 — dashed, so the marker reads as a boundary rather than as data.
                lineStyle: { color: theme.text, type: 'dashed', width: 1 },
                data: [{ xAxis: marker.index }],
              },
            }
          : {}),
      };
    }), ...(line ? [lineSeries(line, groups.length, theme)] : [])],
  };
}

function lineSeries(line: ChartBarLine, groupCount: number, theme: ChartTheme) {
  const color = seriesColor(theme, line.colorIndex ?? groupCount);
  return {
    id: line.id,
    name: line.name,
    type: 'line',
    smooth: false,
    symbol: 'circle',
    symbolSize: 7,
    lineStyle: { color, width: 2 },
    itemStyle: { color },
    z: 3,
    data: line.points.map((p) => ({
      value: p.value,
      valueLabel: p.valueLabel,
      tipLabel: p.label,
      tipHeading: line.name,
    })),
  };
}
