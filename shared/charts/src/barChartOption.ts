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
  bars: ChartBar[];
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
}

export function barChartOption(input: BarChartInput, theme: ChartTheme): ChartOption {
  const groups: ChartBarGroup[] = input.groups && input.groups.length > 0
    ? input.groups
    : [{ id: 'bars', name: '', colorIndex: 0, bars: input.bars }];
  const grouped = !!(input.groups && input.groups.length > 0);
  const categories = (grouped ? groups[0].bars : input.bars).map((bar) => bar.category);
  return {
    color: theme.series,
    backgroundColor: 'transparent',
    animation: true,
    textStyle: { color: theme.text },
    legend: grouped
      ? {
          show: true, top: 0, itemWidth: 16, itemHeight: 8, itemGap: 12,
          textStyle: { color: theme.textMuted, fontSize: 11 }, data: groups.map((g) => g.name),
        }
      : undefined,
    grid: { left: 8, right: 14, top: grouped ? 40 : 24, bottom: 6, containLabel: true },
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
    series: groups.map((group, index) => {
      const color = seriesColor(theme, group.colorIndex ?? index);
      return {
        id: group.id,
        ...(grouped ? { name: group.name } : {}),
        type: 'bar',
        barMaxWidth: grouped ? 28 : 48,
        itemStyle: { color, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: input.labelPosition === 'insideTop' ? 'insideTop' : 'top',
          color: input.labelPosition === 'insideTop' ? theme.surface : theme.text,
          fontSize: grouped ? 10 : 11,
          formatter: (params: unknown) => (params as { data?: { valueLabel?: string } }).data?.valueLabel ?? '',
        },
        data: group.bars.map((bar) => ({
          value: bar.value,
          valueLabel: bar.valueLabel,
          tipLabel: bar.label ?? bar.category,
          ...(grouped ? { tipHeading: group.name } : {}),
        })),
      };
    }),
  };
}
