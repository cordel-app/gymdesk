import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CHART_SERIES_ROLES,
  CHART_THEME_ROLES,
  type ChartTheme,
  defaultChartTheme,
  resolveChartTheme,
  seriesColor,
} from '../../../shared/charts/src/chartTheme';
import { lineChartOption, tooltipHtml } from '../../../shared/charts/src/lineChartOption';
import { segmentPoints } from '../../../shared/charts/src/series';
import { barChartOption } from '../../../shared/charts/src/barChartOption';
import { donutChartOption } from '../../../shared/charts/src/donutChartOption';

// #1037 stage 4 — `@gymdesk/charts`, the shared charting layer, and the rules
// that keep it the *only* charting implementation in the repository.
//
// This lives in the API suite for #1009's reason, the one that already put
// `members-app-native.unit.test.ts`, `members-app-theme-consumption.unit.test.ts`
// and `mobile-shell-profile.unit.test.ts` here: CI runs `npm test` in `api/`
// only, so a rule that has to hold on every push belongs in this suite even
// when what it covers is another workspace. The modules it imports are pure
// TypeScript with no DOM and no React, which is exactly why the layer is split
// the way it is.

const ROOT = join(__dirname, '..', '..', '..');
const CHARTS = join(ROOT, 'shared', 'charts');

/** A colour spelled in a source file: always a quoted literal, never a `#1037`. */
const QUOTED_COLOR = /['"`]#[0-9a-fA-F]{3,8}['"`]/;

function read(...parts: string[]): string {
  return readFileSync(join(ROOT, ...parts), 'utf8');
}

/** A reader over a fixed map, as a browser's `getComputedStyle` behaves. */
function reader(values: Record<string, string>) {
  return (variable: string) => values[variable] ?? '';
}

const THEME: ChartTheme = {
  text: '#101010',
  textMuted: '#808080',
  axisLine: '#dddddd',
  surface: '#fefefe',
  surfaceBorder: '#cccccc',
  secondary: '#fafafa',
  secondaryBorder: '#999999',
  series: ['#111111', '#222222', '#333333'],
};

describe('the theme a chart is painted with', () => {
  it('resolves every role from the CSS variable that holds it', () => {
    const theme = resolveChartTheme(reader({
      '--gd-text': '#000080',
      '--gd-text-muted': '#555555',
      '--gd-border': '#eeeeee',
      '--gd-card-bg': '#fdfdfd',
      '--gd-card-border': '#dcdcdc',
      '--gd-primary-btn': '#ff00ff',
      '--gd-status-info': '#0000ff',
      '--gd-status-success': '#00ff00',
      '--gd-status-warning': '#ffaa00',
    }));
    expect(theme).toEqual({
      text: '#000080',
      textMuted: '#555555',
      axisLine: '#eeeeee',
      surface: '#fdfdfd',
      surfaceBorder: '#dcdcdc',
      secondary: CHART_THEME_ROLES.secondary.fallback,
      secondaryBorder: CHART_THEME_ROLES.secondaryBorder.fallback,
      series: ['#ff00ff', '#0000ff', '#00ff00', '#ffaa00'],
    });
  });

  it('falls back when a variable is unset, blank or whitespace', () => {
    // A variable resolving to '' is what `getComputedStyle` answers before
    // `applyTokens()` has run; handing that to ECharts makes it paint its own
    // default, which is the one thing §23/§40 forbid.
    const theme = resolveChartTheme(reader({ '--gd-text': '   ', '--gd-card-bg': '' }));
    expect(theme.text).toBe(CHART_THEME_ROLES.text.fallback);
    expect(theme.surface).toBe(CHART_THEME_ROLES.surface.fallback);
    expect(theme.series).toEqual(CHART_SERIES_ROLES.map((role) => role.fallback));
    expect(theme).toEqual(defaultChartTheme());
  });

  it('trims the value, because a custom property keeps its leading space', () => {
    expect(resolveChartTheme(reader({ '--gd-text': ' #123456 ' })).text).toBe('#123456');
  });

  it('cycles the palette rather than inventing a colour for the fifth period', () => {
    // §24 — any number of initial-reading changes, and a Theme that declares
    // four series colours. The fifth period repeats the first.
    expect(seriesColor(THEME, 0)).toBe('#111111');
    expect(seriesColor(THEME, 3)).toBe('#111111');
    expect(seriesColor(THEME, 4)).toBe('#222222');
    expect(seriesColor({ ...THEME, series: [] }, 1)).toBe(defaultChartTheme().series[1]);
  });

  it('declares no status-error role, so no period is painted as a failure', () => {
    expect(CHART_SERIES_ROLES.map((role) => role.variable)).not.toContain('--gd-status-error');
  });
});

describe('segmenting points into one series per group', () => {
  const points = [
    { x: 1, y: 80, group: 0 },
    { x: 2, y: 78, group: 0 },
    { x: 3, y: 76, group: 1 },
    { x: 4, y: 75, group: 1 },
  ];

  it('keeps one series while the group does not change', () => {
    const series = segmentPoints([{ x: 1, y: 1 }, { x: 2, y: 2 }]);
    expect(series).toHaveLength(1);
    expect(series[0].points).toHaveLength(2);
    expect(series[0].bridgeCount).toBe(0);
  });

  it('starts a new series at a group boundary and bridges it to the previous one', () => {
    const series = segmentPoints(points);
    expect(series).toHaveLength(2);
    expect(series[0].points.map((p) => p.x)).toEqual([1, 2]);
    // §23 — the line is continuous across a boundary: the new segment repeats
    // the previous segment's last *real* reading rather than interpolating one.
    expect(series[1].bridgeCount).toBe(1);
    expect(series[1].points.map((p) => p.x)).toEqual([2, 3, 4]);
    expect(series[1].points[0]).toEqual(points[1]);
  });

  it('colours a series by its group, not by its position', () => {
    const series = segmentPoints([{ x: 1, y: 1, group: 0 }, { x: 2, y: 2, group: 2 }]);
    expect(series.map((s) => s.colorIndex)).toEqual([0, 2]);
  });

  it('answers nothing for no points', () => {
    expect(segmentPoints([])).toEqual([]);
  });
});

describe('the line chart option', () => {
  const option = (overrides = {}) => lineChartOption({
    series: segmentPoints([
      { x: 10, y: 80, group: 0, label: '01 Sep', valueLabel: '80 kg' },
      { x: 20, y: 76, group: 1, label: '22 Sep', valueLabel: '76 kg' },
    ]),
    reference: { value: 70, label: 'Target 70 kg' },
    zoom: true,
    ...overrides,
  }, THEME) as any;

  it('smooths the line monotonically, so the curve invents no reading', () => {
    // §14 — a plain cubic spline overshoots, and an overshoot *is* a value the
    // member never recorded.
    for (const series of option().series) {
      expect(series.smooth).toBe(true);
      expect(series.smoothMonotone).toBe('x');
    }
  });

  it('draws a point bigger than the line, and none for a bridge', () => {
    const [first, second] = option().series;
    expect(first.lineStyle.width).toBeLessThan(first.symbolSize); // §15
    expect(first.data.map((d: any) => d.symbolSize)).toEqual([8]);
    // The bridged point is the previous period's reading, already on screen.
    expect(second.data.map((d: any) => d.symbolSize)).toEqual([0, 8]);
  });

  it('#3435: draws a solid `!` disc over an alerting point, in its series colour, and nothing elsewhere', () => {
    const o = lineChartOption({
      series: [{ id: 'p', colorIndex: 0, points: [{ x: 1, y: 10, alert: true }, { x: 2, y: 20 }] }],
    }, THEME) as any;
    const [alerting, plain] = o.series[0].data;
    expect(alerting.label).toMatchObject({ show: true, formatter: '!', backgroundColor: THEME.series[0], color: THEME.surface });
    expect(alerting.symbolSize).toBe(8);
    expect(plain.label).toBeUndefined();
    // A selected point shows its flag instead; the tooltip still carries the status.
    const selected = lineChartOption({
      series: [{ id: 'p', points: [{ x: 1, y: 10, alert: true, label: 'd', valueLabel: 'v' }] }], selectedX: 1,
    }, THEME) as any;
    expect(selected.series[0].data[0].label.formatter).toBe('d\nv');
  });

  it('takes every colour from the theme and spells none of its own', () => {
    const hexes = JSON.stringify(option(), (_key, value) => (typeof value === 'function' ? undefined : value))
      .match(/#[0-9a-fA-F]{3,8}/g) ?? [];
    const allowed = new Set([...THEME.series, THEME.text, THEME.textMuted, THEME.axisLine, THEME.surface, THEME.surfaceBorder]);
    expect(hexes.length).toBeGreaterThan(0);
    for (const hex of hexes) expect(allowed).toContain(hex);
  });

  it('gives each period its own palette entry', () => {
    const [first, second] = option().series;
    expect(first.lineStyle.color).toBe(THEME.series[0]);
    expect(second.lineStyle.color).toBe(THEME.series[1]);
  });

  it('marks the reference line once, dashed, and not at all without one', () => {
    const withRef = option();
    expect(withRef.series[0].markLine.data).toEqual([{ yAxis: 70 }]);
    expect(withRef.series[0].markLine.lineStyle.type).toBe('dashed');
    // One line, not one per period.
    expect(withRef.series[1].markLine).toBeUndefined();
    expect(option({ reference: null }).series[0].markLine).toBeUndefined();
  });

  it('scales the value axis, so a narrow band of readings is readable', () => {
    expect(option().yAxis.scale).toBe(true);
  });

  it('leaves the page its own background and its own wheel', () => {
    expect(option().backgroundColor).toBe('transparent');
    expect(option().dataZoom[0].zoomOnMouseWheel).toBe(false);
    expect(option({ zoom: false }).dataZoom).toBeUndefined();
  });

  it('draws the points with no line between them when asked (#4914)', () => {
    const [series] = option({ pointsOnly: true }).series;
    expect(series.lineStyle.width).toBe(0);
    expect(series.symbolSize).toBeGreaterThan(0);
  });

  it('fills only when asked, which is what an area chart is', () => {
    expect(option().series[0].areaStyle).toBeUndefined();
    expect(option({ area: true }).series[0].areaStyle.color).toBe(THEME.series[0]);
  });

  it('draws a compact legend and the selected point\'s flag when asked (#2224)', () => {
    const o = option({
      selectedX: 20,
      legend: [{ name: 'Reading', kind: 'primary' }, { name: 'Target', kind: 'reference' }],
    });
    expect(o.legend.data).toEqual(['Reading', 'Target']);
    const target = o.series.find((x: any) => x.name === 'Target');
    expect(target.lineStyle.type).toBe('dashed');
    const flagged = o.series.flatMap((x: any) => x.data).filter((d: any) => d.label?.show);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].label.formatter).toBe('22 Sep\n76 kg');
    expect(option().legend).toBeUndefined();
  });

  it('prints the labels the page formatted, and escapes them', () => {
    const formatter = option().tooltip.formatter;
    expect(formatter({ data: { tipLabel: '01 Sep', valueLabel: '80 kg' } }))
      .toBe('<span>01 Sep</span><br/><strong>80 kg</strong>');
    expect(formatter({})).toBe('');
    expect(tooltipHtml({ label: '<b>x</b>' })).toBe('<span>&lt;b&gt;x&lt;/b&gt;</span>');
    expect(tooltipHtml({})).toBe('');
  });

  it('#3499: a heading leads one layout — bold uppercase heading, date, lines, bold total', () => {
    const formatter = option().tooltip.formatter;
    expect(formatter({ data: { tipHeading: 'Paid', tipLabel: '01 Sep', detailLines: ['Fee × 1: €70', 'Locker × 1: €5'], valueLabel: '€75' } }))
      .toBe('<strong style="text-transform:uppercase">Paid</strong><br/><span>01 Sep</span><br/>'
        + '<span>Fee × 1: €70</span><br/><span>Locker × 1: €5</span><br/><strong>€75</strong>');
    expect(tooltipHtml({ heading: 'No <charge>', label: '01 Oct', valueLabel: '€0' }))
      .toBe('<strong style="text-transform:uppercase">No &lt;charge&gt;</strong><br/><span>01 Oct</span><br/><strong>€0</strong>');
  });

  it('formats an axis tick with the caller’s own formatter, never its own', () => {
    const labelled = lineChartOption(
      { series: [], axisLabelFormatter: (value) => `day-${value}` },
      THEME,
    ) as any;
    expect(labelled.xAxis.axisLabel.formatter(7)).toBe('day-7');
    expect((lineChartOption({ series: [] }, THEME) as any).xAxis.axisLabel.formatter).toBeUndefined();
  });

  it('is a time axis unless the caller says otherwise', () => {
    expect(option().xAxis.type).toBe('time');
    expect(option({ xAxisType: 'value' }).xAxis.type).toBe('value');
  });
});

describe('the layer is the only charting implementation', () => {
  const APP_DIRS = ['apps/admin/src', 'apps/member/src'];

  function sources(dir: string): string[] {
    const { execSync } = require('child_process');
    return execSync(`find ${join(ROOT, dir)} -type f \\( -name '*.ts' -o -name '*.tsx' \\)`, { encoding: 'utf8' })
      .split('\n').filter(Boolean);
  }

  it('is the only place that imports echarts', () => {
    for (const dir of APP_DIRS) {
      for (const file of sources(dir)) {
        const text = readFileSync(file, 'utf8');
        expect(/from ['"]echarts/.test(text), `${file} imports echarts directly`).toBe(false);
      }
    }
    expect(readFileSync(join(CHARTS, 'src', 'echartsRuntime.ts'), 'utf8')).toContain("import('echarts/core')");
  });

  it('imports echarts dynamically, so it never runs during SSR', () => {
    const runtime = readFileSync(join(CHARTS, 'src', 'echartsRuntime.ts'), 'utf8');
    expect(runtime).not.toMatch(/^import .*from 'echarts/m);
    // The barrel pulls in every chart type the library has.
    expect(runtime).not.toMatch(/import\('echarts'\)/);
  });

  it('is consumed by both apps’ goal charts, which spell no colour', () => {
    for (const file of [
      'apps/admin/src/components/personalGoals/GoalReadingChart.tsx',
      'apps/member/src/components/GoalReadingChart.tsx',
    ]) {
      const text = read(file);
      expect(text, file).toContain("from '@gymdesk/charts'");
      // A colour is always a quoted literal here; a bare `#1037` is a ticket.
      expect(QUOTED_COLOR.test(text), `${file} spells a colour`).toBe(false);
      expect(/\b(rgb|rgba|hsl|hsla)\(/.test(text), `${file} spells a colour`).toBe(false);
    }
  });

  it('resolves no locale key and formats no date inside the layer', () => {
    const { execSync } = require('child_process');
    const files = execSync(`find ${join(CHARTS, 'src')} -type f`, { encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(/\bt\(['"]/.test(text), `${file} resolves a locale key`).toBe(false);
      expect(/toLocaleDateString|next-intl/.test(text), `${file} formats a date`).toBe(false);
    }
  });

  it('is wired into the workspace and into both apps', () => {
    const root = JSON.parse(read('package.json'));
    expect(root.workspaces).toContain('shared/charts');
    for (const app of ['admin', 'member']) {
      const pkg = JSON.parse(read('apps', app, 'package.json'));
      expect(pkg.dependencies['@gymdesk/charts'], app).toBeTruthy();
      // The package ships TypeScript source, so Next has to compile it.
      expect(read('apps', app, 'next.config.js'), app).toContain("transpilePackages: ['@gymdesk/charts']");
      // …and the image has to carry it, or the build fails on the VPS and
      // nowhere else.
      const dockerfile = read('apps', app, 'Dockerfile');
      expect(dockerfile, app).toContain('shared/charts/package');
      expect(dockerfile, app).toContain('COPY shared ./shared');
    }
  });
});

describe('the Today marker and a dashed series (#3311)', () => {
  it('draws a vertical marker at the given x, labelled by the page, beside the reference line', () => {
    const o = lineChartOption({
      series: [{ id: 'a', points: [{ x: 10, y: 5 }] }],
      xMarker: { value: 15, label: 'Today' },
      reference: { value: 3 },
    }, THEME) as any;
    expect(o.series[0].markLine.data).toEqual([{ xAxis: 15 }, { yAxis: 3 }]);
    expect(o.series[0].markLine.label.formatter).toBe('Today');
  });

  it('draws the Today marker as a dashed line in the theme text colour, never solid (#3500)', () => {
    const o = lineChartOption({
      series: [{ id: 'a', points: [{ x: 10, y: 5 }, { x: 20, y: 6 }] }],
      xMarker: { value: 15, label: 'Today' },
    }, THEME) as any;
    expect(o.series[0].markLine.lineStyle.type).toBe('dashed');
    expect(o.series[0].markLine.lineStyle.color).toBe(THEME.text);
    // Silent, so it never takes a point's hover or click away.
    expect(o.series[0].markLine.silent).toBe(true);
    expect(o.series[0].markLine.label.show).toBe(true);
  });

  it('draws a dashed series dashed and every other one solid', () => {
    const o = lineChartOption({
      series: [
        { id: 'record', points: [{ x: 1, y: 1 }] },
        { id: 'projection', dashed: true, points: [{ x: 2, y: 2 }] },
      ],
      xMinInterval: 1000,
    }, THEME) as any;
    expect(o.series[0].lineStyle.type).toBe('solid');
    expect(o.series[1].lineStyle.type).toBe('dashed');
    expect(o.xAxis.minInterval).toBe(1000);
  });
});

describe('the Today label spacing and the legend (#3311 stage 2)', () => {
  const three = [
    { id: 'p', name: 'Historical payments', points: [{ x: 1, y: 1 }] },
    { id: 's', name: 'Scheduled Billing Events', points: [] },
    { id: 'f', name: 'Forecast', dashed: true, points: [{ x: 3, y: 3 }] },
  ];

  it('leaves room above the plot for a labelled marker and lifts the label into it', () => {
    const without = lineChartOption({ series: three, legendPosition: 'bottom' }, THEME) as any;
    const withMarker = lineChartOption({ series: three, legendPosition: 'bottom', xMarker: { value: 2, label: 'Today' } }, THEME) as any;
    expect(withMarker.grid.top).toBeGreaterThan(without.grid.top);
    expect(withMarker.series[0].markLine.label.distance).toBeGreaterThan(0);
    // The marker itself stays at the given x.
    expect(withMarker.series[0].markLine.data).toEqual([{ xAxis: 2 }]);
  });

  it('names every series in a legend under the plot, empty ones included, styled as the series', () => {
    const o = lineChartOption({ series: three, legendPosition: 'bottom', xMarker: { value: 2, label: 'Today' } }, THEME) as any;
    expect(o.legend.data).toEqual(['Historical payments', 'Scheduled Billing Events', 'Forecast']);
    expect(o.legend.bottom).toBe(0);
    expect(o.legend.top).toBeUndefined();
    expect(o.grid.bottom).toBeGreaterThan(6);
    // ECharts draws a line series' legend icon from its own colour and line style.
    expect(o.series.map((s: any) => s.name)).toEqual(['Historical payments', 'Scheduled Billing Events', 'Forecast']);
    expect(o.series[2].lineStyle.type).toBe('dashed');
  });

  it('keeps the legend on top by default', () => {
    const o = lineChartOption({ series: three }, THEME) as any;
    expect(o.legend.top).toBe(0);
    expect(o.grid.top).toBe(34);
  });
});

describe('a point drawn with its own marker on one line (#3311 stage 4)', () => {
  it('passes a point symbol through, and leaves a point without one on the series circle', () => {
    const o = lineChartOption({
      series: [{ id: 'one', points: [{ x: 1, y: 1, symbol: 'diamond' }, { x: 2, y: 2 }, { x: 3, y: 3, symbol: 'emptyCircle' }] }],
    }, THEME) as any;
    expect(o.series).toHaveLength(1);
    expect(o.series[0].symbol).toBe('circle');
    expect(o.series[0].data.map((d: any) => d.symbol)).toEqual(['diamond', undefined, 'emptyCircle']);
    expect(o.legend).toBeUndefined();
  });
});

describe('the bar chart option and fixed axis ranges (#3574)', () => {
  const bars = barChartOption({
    bars: [
      { category: 'Breakfast', value: 87, valueLabel: '87 %' },
      { category: 'Lunch', value: null },
    ],
    yRange: { min: 0, max: 100 },
  }, THEME) as any;

  it('prints the page\'s label above each bar and draws no bar for a null value', () => {
    const series = bars.series[0];
    expect(series.type).toBe('bar');
    expect(series.label.position).toBe('top');
    expect(series.label.formatter({ data: series.data[0] })).toBe('87 %');
    expect(series.data[1].value).toBeNull();
    expect(bars.xAxis.data).toEqual(['Breakfast', 'Lunch']);
    expect(bars.yAxis).toMatchObject({ min: 0, max: 100 });
  });

  it('takes every colour from the theme', () => {
    const hexes = JSON.stringify(bars, (_key, value) => (typeof value === 'function' ? undefined : value))
      .match(/#[0-9a-fA-F]{3,8}/g) ?? [];
    const allowed = new Set([...THEME.series, THEME.text, THEME.textMuted, THEME.axisLine, THEME.surface, THEME.surfaceBorder]);
    expect(hexes.length).toBeGreaterThan(0);
    for (const hex of hexes) expect(allowed).toContain(hex);
  });

  it('lets a line chart fix its value range and its x ticks, and leaves them free otherwise', () => {
    const series = segmentPoints([{ x: 0, y: 90 }, { x: 1, y: 95 }]);
    const fixed = lineChartOption({ series, xAxisType: 'value', yRange: { min: 80, max: 100 }, xRange: { min: 0, max: 11, interval: 1 } }, THEME) as any;
    expect(fixed.yAxis).toMatchObject({ min: 80, max: 100, scale: true });
    expect(fixed.xAxis).toMatchObject({ min: 0, max: 11, interval: 1 });
    const free = lineChartOption({ series }, THEME) as any;
    expect(free.yAxis.min).toBeUndefined();
    expect(free.xAxis.interval).toBeUndefined();
  });
});

describe('#3600 — grouped bars and grouped x-axis labels', () => {
  it('draws one bar series per group, side by side, with a legend and the exact value above each bar', () => {
    const o = barChartOption({
      bars: [],
      groups: [
        { id: 'previous', name: 'Previous week', colorIndex: 0, bars: [{ category: 'Mon', value: 50, valueLabel: '50 %' }] },
        { id: 'current', name: 'This week', colorIndex: 1, bars: [{ category: 'Mon', value: 100, valueLabel: '100 %' }] },
      ],
    }, THEME) as any;
    expect(o.series.map((s: any) => s.name)).toEqual(['Previous week', 'This week']);
    expect(o.legend.data).toEqual(['Previous week', 'This week']);
    expect(o.xAxis.data).toEqual(['Mon']);
    expect(o.series[1].label.formatter({ data: o.series[1].data[0] })).toBe('100 %');
    expect(o.series[0].itemStyle.color).not.toBe(o.series[1].itemStyle.color);
    expect(o.tooltip.formatter({ data: o.series[1].data[0] })).toContain('This week');
  });

  it('formats the value axis and prints each group label once, at its centre, on a second axis row', () => {
    const o = lineChartOption({
      series: [{ id: 'a', points: [{ x: 0, y: 50 }, { x: 4, y: 80 }] }],
      xAxisType: 'value',
      xRange: { min: 0, max: 4, interval: 1 },
      valueAxisFormatter: (v) => `${v} %`,
      xAxisGroups: [{ label: '09/2026', center: 1.5 }, { label: '10/2026', center: 4 }],
    }, THEME) as any;
    expect(o.yAxis.axisLabel.formatter(80)).toBe('80 %');
    expect(Array.isArray(o.xAxis)).toBe(true);
    const row = o.xAxis[1];
    expect(row.interval).toBe(0.5);
    expect(row.axisLabel.formatter(1.5)).toBe('09/2026');
    expect(row.axisLabel.formatter(1)).toBe('');
    expect(row.axisLabel.formatter(4)).toBe('10/2026');
    // Without groups the axis is the single object it always was.
    expect(Array.isArray((lineChartOption({ series: [] }, THEME) as any).xAxis)).toBe(false);
  });
});

describe('#4281 — a bar group in the Theme\'s secondary colour', () => {
  it('fills it with the secondary colour, outlined in its border, beside a primary group', () => {
    const o = barChartOption({
      bars: [],
      groups: [
        { id: 'reg', name: 'Registrations', colorIndex: 0, bars: [{ category: 'Jan', value: 3 }] },
        { id: 'dep', name: 'Departures', appearance: 'secondary', bars: [{ category: 'Jan', value: 1 }] },
      ],
      line: { id: 'active', name: 'Active', colorIndex: 1, points: [{ value: 10 }] },
    }, THEME) as any;
    expect(o.series[0].itemStyle.color).toBe(THEME.series[0]);
    expect(o.series[1].itemStyle).toMatchObject({ color: THEME.secondary, borderColor: THEME.secondaryBorder, borderWidth: 1 });
    expect(o.series[2].lineStyle.color).toBe(THEME.series[1]);
  });
});

describe('#4217 stage 2 — bars with a line over them, a Today marker, and a donut', () => {
  const combo = barChartOption({
    bars: [{ category: 'W1', value: 3 }, { category: 'W2', value: 0 }, { category: 'W3', value: 2 }],
    barsName: 'Booked',
    line: { id: 'attended', name: 'Attended', colorIndex: 2, points: [{ value: 2, valueLabel: '2' }, { value: 0 }, { value: 0 }] },
    xMarker: { index: 1, label: 'Today' },
    showValueLabels: false,
  }, THEME) as any;

  it('draws the line on the bars\' categories, in its own colour, with a legend for both', () => {
    expect(combo.series.map((s: any) => s.type)).toEqual(['bar', 'line']);
    expect(combo.legend.data).toEqual(['Booked', 'Attended']);
    expect(combo.series[1].data.map((d: any) => d.value)).toEqual([2, 0, 0]);
    expect(combo.series[1].lineStyle.color).toBe(THEME.series[2]);
    expect(combo.series[0].label.show).toBe(false);
  });

  it('marks Today on its category, dashed in the text colour', () => {
    const mark = combo.series[0].markLine;
    expect(mark.data).toEqual([{ xAxis: 1 }]);
    expect(mark.lineStyle).toMatchObject({ type: 'dashed', color: THEME.text });
    expect(mark.label.formatter).toBe('Today');
    expect(mark.silent).toBe(true);
  });

  it('draws no marker outside the categories and no legend without a line', () => {
    const plain = barChartOption({ bars: [{ category: 'W1', value: 1 }], xMarker: { index: 5 } }, THEME) as any;
    expect(plain.series[0].markLine).toBeUndefined();
    expect(plain.legend).toBeUndefined();
  });

  it('draws a ring of slices in the theme palette, cycling it, with the page\'s tooltip', () => {
    const slices = Array.from({ length: 6 }, (_, i) => ({ id: String(i), name: `A${i}`, value: i + 1, valueLabel: `${i + 1} (x %)` }));
    const o = donutChartOption({ slices }, THEME) as any;
    const pie = o.series[0];
    expect(pie.type).toBe('pie');
    expect(pie.radius[0]).not.toBe('0%');
    expect(pie.data[THEME.series.length].itemStyle.color).toBe(pie.data[0].itemStyle.color);
    expect(pie.data[1].itemStyle.color).toBe(THEME.series[1]);
    expect(o.tooltip.formatter({ data: pie.data[2] })).toContain('3 (x %)');
    const hexes = JSON.stringify(o, (_k, v) => (typeof v === 'function' ? undefined : v)).match(/#[0-9a-fA-F]{3,8}/g) ?? [];
    const allowed = new Set([...THEME.series, THEME.text, THEME.textMuted, THEME.axisLine, THEME.surface, THEME.surfaceBorder]);
    for (const hex of hexes) expect(allowed).toContain(hex);
  });
});
