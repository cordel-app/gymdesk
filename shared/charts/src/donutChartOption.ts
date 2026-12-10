/**
 * #4217 stage 2 — the ECharts option a donut chart is drawn from, as a pure
 * function of its slices and its resolved theme (the third chart type, after
 * `lineChartOption.ts` and `barChartOption.ts`).
 *
 * Each slice carries the label its tooltip prints, already formatted by the page
 * (a percentage with its locale, say), so nothing here formats a number or
 * resolves a locale key. Every colour comes from the theme, cycling its series
 * palette for an eleventh slice rather than inventing one.
 */

import { type ChartTheme, seriesColor } from './chartTheme';
import { type ChartOption, tooltipHtml } from './lineChartOption';

export interface ChartSlice {
  id: string;
  /** The slice's name — already translated. */
  name: string;
  value: number;
  /** The tooltip's value line — say `12 (30 %)`. */
  valueLabel?: string;
}

export interface DonutChartInput {
  slices: ChartSlice[];
}

export function donutChartOption(input: DonutChartInput, theme: ChartTheme): ChartOption {
  return {
    color: theme.series,
    backgroundColor: 'transparent',
    animation: true,
    textStyle: { color: theme.text },
    tooltip: {
      trigger: 'item',
      triggerOn: 'mousemove|click',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.surfaceBorder,
      textStyle: { color: theme.text, fontSize: 12 },
      formatter: (params: unknown) => {
        const data = (params as { data?: { name?: string; valueLabel?: string } }).data;
        return data ? tooltipHtml({ label: data.name, valueLabel: data.valueLabel }) : '';
      },
    },
    series: [
      {
        id: 'donut',
        type: 'pie',
        radius: ['50%', '78%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: true,
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderColor: theme.surface, borderWidth: 2 },
        data: input.slices.map((slice, index) => ({
          id: slice.id,
          name: slice.name,
          value: slice.value,
          valueLabel: slice.valueLabel,
          itemStyle: { color: seriesColor(theme, index) },
        })),
      },
    ],
  };
}
