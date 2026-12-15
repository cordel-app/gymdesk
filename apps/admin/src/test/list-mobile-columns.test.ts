import { describe, expect, it } from 'vitest';
import { readProductsPageSource } from './productsSource';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  LIST_ACTIONS_CELL_CLASS, LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS,
  LIST_MOBILE_COLLAPSE_CLASS, LIST_MOBILE_MEDIA_QUERY, LIST_MOBILE_SCROLL_CLASS,
  LIST_NAME_CELL_CLASS, LIST_NAME_VALUE_CLASS, LIST_RESPONSIVE_CSS,
  LIST_SCROLLER_CLASS, LIST_SECONDARY_CELL_CLASS,
  listCellClass, listCellClasses, listScrollerClass,
} from '../components/listChrome';

// #1011 — what the mobile list mechanism *does*. The companion gate in
// `api/src/test/admin-list-mobile-columns.unit.test.ts` (there, because CI runs
// `npm test` in `api/` only) asserts that no list opts out of it.
//
// apps/admin has no component-test infra (see docs/architecture.md's TL;DR), so
// the half that cannot be imported is scanned the way mobile-sidebar-scroll.ts
// (#883) scans AppShell.

const COMPONENTS_DIR = join(__dirname, '..', 'components');
const APP_DIR = join(__dirname, '..', 'app', '[locale]');

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
}

function read(file: string): string {
  return stripComments(readFileSync(join(COMPONENTS_DIR, file), 'utf-8'));
}

function readPage(...segments: string[]): string {
  return stripComments(readFileSync(join(APP_DIR, ...segments, 'page.tsx'), 'utf-8'));
}

/** The CSS rules whose selector list mentions `needle`. */
function rulesMentioning(needle: string): string[] {
  const out: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(LIST_RESPONSIVE_CSS)) !== null) {
    if (match[1].includes(needle)) out.push(`${match[1].trim()}{${match[2]}}`);
  }
  return out;
}

describe('a column says what it is on a phone', () => {
  it('maps each behaviour to its one class', () => {
    expect(listCellClass('name')).toBe(LIST_NAME_CELL_CLASS);
    expect(listCellClass('actions')).toBe(LIST_ACTIONS_CELL_CLASS);
    expect(listCellClass('secondary')).toBe(LIST_SECONDARY_CELL_CLASS);
    // A kept column needs no class: it is simply never hidden.
    expect(listCellClass('keep')).toBe('');
  });

  it('defaults to secondary, so a column that says nothing is not forced onto the row', () => {
    expect(listCellClass()).toBe(LIST_SECONDARY_CELL_CLASS);
  });

  it('gives the list one wrapper per behaviour of its secondary columns', () => {
    expect(listScrollerClass('collapse')).toBe(`${LIST_SCROLLER_CLASS} ${LIST_MOBILE_COLLAPSE_CLASS}`);
    expect(listScrollerClass('scroll')).toBe(`${LIST_SCROLLER_CLASS} ${LIST_MOBILE_SCROLL_CLASS}`);
  });
});

describe('the stylesheet', () => {
  it('exists only below the breakpoint, so desktop is untouched (§4)', () => {
    expect(LIST_RESPONSIVE_CSS).toContain(`@media ${LIST_MOBILE_MEDIA_QUERY}`);
    // One top-level block: every rule is inside the media query, none beside it.
    expect(LIST_RESPONSIVE_CSS.match(/@media/g)).toHaveLength(1);
    const body = LIST_RESPONSIVE_CSS.slice(LIST_RESPONSIVE_CSS.indexOf('{') + 1);
    expect(body.trim().endsWith('}')).toBe(true);
    expect(body.replace(/\}\s*$/, '')).not.toContain('}\n}');
  });

  it('mirrors AppShell’s own breakpoint rather than declaring a second one', () => {
    expect(read('AppShell.tsx')).toContain('@media (max-width: 768px)');
    expect(LIST_MOBILE_MEDIA_QUERY).toBe('(max-width: 768px)');
  });

  it('hides a secondary column only where its value is one tap away', () => {
    const hidden = rulesMentioning(LIST_SECONDARY_CELL_CLASS);
    expect(hidden).toHaveLength(1);
    // Inline styles are what every cell carries, so only !important wins.
    expect(hidden[0]).toContain('display: none !important');
    // …and only under the collapse wrapper: a flat list has nowhere to read a
    // hidden value, which is why it scrolls instead (`Q2 scroll`).
    expect(hidden[0]).toContain(LIST_MOBILE_COLLAPSE_CLASS);
  });

  it('never hides the name or the actions', () => {
    for (const cls of [LIST_NAME_CELL_CLASS, LIST_NAME_VALUE_CLASS, LIST_ACTIONS_CELL_CLASS]) {
      for (const rule of rulesMentioning(cls)) expect(rule).not.toContain('display: none');
    }
  });

  it('truncates the name instead, with no horizontal page scroll', () => {
    const name = rulesMentioning(LIST_NAME_VALUE_CLASS).join('\n');
    expect(name).toContain('text-overflow: ellipsis');
    expect(name).toContain('white-space: nowrap');
    expect(name).toMatch(/max-width:\s*\d+vw/);
    // Whatever is left over scrolls inside the list's own wrapper.
    expect(rulesMentioning(LIST_SCROLLER_CLASS).join('\n')).toContain('overflow-x: auto');
  });

  it('pins the identity and the actions to the edges of a scrolling row', () => {
    const pinned = rulesMentioning(LIST_MOBILE_SCROLL_CLASS).join('\n');
    expect(pinned).toContain('position: sticky');
    expect(pinned).toContain('left: 0');
    expect(pinned).toContain('right: 0');
    // The table may grow past the wrapper, which is what gives the block
    // between the two pinned cells somewhere to scroll.
    expect(pinned).toContain('width: auto !important');
  });

  it('paints a pinned cell the surface the row already is', () => {
    // Read from listChrome's own constants (#724), never respelled: a pinned
    // cell a different white from its row is what a second literal looks like.
    expect(LIST_RESPONSIVE_CSS).toContain('var(--gd-card-bg, #ffffff)');
    expect(LIST_RESPONSIVE_CSS).toContain('var(--gd-app-bg, #f0f0f0)');
    expect(LIST_RESPONSIVE_CSS).toContain('var(--gd-border, #e5e7eb)');
  });
});

describe('the sheet is mounted once', () => {
  it('by AppShell, for every screen', () => {
    const shell = read('AppShell.tsx');
    expect(shell).toContain("import { ListResponsiveStyles } from './ListResponsiveStyles'");
    expect(shell.match(/<ListResponsiveStyles \/>/g)).toHaveLength(1);
  });

  it('and the component declares no rules of its own', () => {
    const styles = read('ListResponsiveStyles.tsx');
    expect(styles).toContain('<InlineStyle css={LIST_RESPONSIVE_CSS} />');
    expect(styles).not.toContain('@media');
    expect(styles).not.toMatch(/#[0-9a-fA-F]{3,6}/);
  });
});

describe('DataTable reads the declaration', () => {
  const table = read('DataTable.tsx');

  it('wraps the table so the scroll stays inside the list', () => {
    expect(table).toContain('<div className={scroller}>');
  });

  it('derives the secondary behaviour from whether the row expands', () => {
    // A row that expands reads its hidden columns one tap below itself; a flat
    // row has nowhere to read them, so they stay and the middle scrolls.
    expect(table).toContain("listScrollerClass(expandable ? 'collapse' : 'scroll')");
  });

  it('puts the column’s class on both halves of the column', () => {
    expect(table.match(/className=\{listCellClass\(col\.mobile\)\}/g)).toHaveLength(2);
  });

  it('truncates the name cell and keeps its full value in the title', () => {
    expect(table).toContain(`<div className={LIST_NAME_VALUE_CLASS}>{value}</div>`);
    expect(table).toContain("title={col.mobile === 'name' ? col.title?.(row) : undefined}");
  });
});


// ── stage 2: the grid lists ────────────────────────────────────────────────
//
// `DataTable` is one component, so the twelve table lists moved with it. The
// three pages laid out from their own `LIST_COLUMNS` declaration (#637's shape)
// write their cells by hand, so each one adopts the mechanism itself — which is
// exactly why what they may write is asserted here, once, rather than three
// times in three page guards.

describe('a grid list cannot hide a cell the way a table can', () => {
  it('turns the row into a flex line below the breakpoint', () => {
    const row = rulesMentioning(LIST_GRID_ROW_CLASS);
    // The tracks live on the row, so a hidden cell would leave its track behind
    // and slide every cell after it under the wrong title. Only `!important`
    // beats the inline `display: 'grid'`.
    expect(row.join('\n')).toContain('display: flex !important');
    // The identity takes the leftover width; the actions stay at the end.
    const name = row.filter((r) => r.includes(LIST_NAME_CELL_CLASS)).join('\n');
    expect(name).toContain('flex: 1 1 auto');
    expect(name).toContain('min-width: 0');
    expect(row.filter((r) => r.includes(LIST_ACTIONS_CELL_CLASS)).join('\n'))
      .toContain('margin-left: auto');
  });

  it('releases the desktop track minimum, so nothing scrolls on a phone (`Q3`)', () => {
    const released = rulesMentioning(LIST_MIN_WIDTH_CLASS);
    expect(released).toHaveLength(1);
    expect(released[0]).toContain('min-width: 0 !important');
  });

  it('gives each column its class from the column\u2019s own declaration', () => {
    const columns = [
      { key: 'name', mobile: 'name' },
      { key: 'email', mobile: 'secondary' },
      { key: 'status', mobile: 'keep' },
      { key: 'actions', mobile: 'actions' },
    ] as const;
    expect(listCellClasses(columns)).toEqual({
      name: LIST_NAME_CELL_CLASS,
      email: LIST_SECONDARY_CELL_CLASS,
      status: '',
      actions: LIST_ACTIONS_CELL_CLASS,
    });
  });
});

describe('the three grid lists are on it', () => {
  const PAGES: Array<[string, string]> = [
    ['Products', stripComments(readProductsPageSource(join(APP_DIR, 'financials', 'products', 'page.tsx')))],
    ['Members', readPage('members')],
    ['Training Plans', readPage('training-plans')],
  ];

  it.each(PAGES)('%s declares what every column is on a phone', (_name, src) => {
    const columns = src.match(/const LIST_COLUMNS: ListColumn\[\] = \[[\s\S]*?\n\];/)?.[0] ?? '';
    expect(columns).not.toBe('');
    const keys = [...columns.matchAll(/\bkey: '/g)].length;
    expect(keys).toBeGreaterThan(0);
    expect([...columns.matchAll(/\bmobile: '/g)]).toHaveLength(keys);
    // One identity per row: never none, never two.
    expect([...columns.matchAll(/mobile: 'name'/g)]).toHaveLength(1);
    expect([...columns.matchAll(/mobile: 'actions'/g)]).toHaveLength(1);
  });

  it.each(PAGES)('%s reads its classes from listChrome rather than spelling them', (_name, src) => {
    expect(src).toContain('const CELL_CLASS = listCellClasses(LIST_COLUMNS);');
    // The page names no class of its own — the gate in the API suite scans for
    // that across the whole app; here it is the three pages this stage touched.
    expect(src).not.toMatch(/gd-list-/);
  });

  it.each(PAGES)('%s puts the row class on the header band and on the row', (_name, src) => {
    // Both halves, or the titles would lay out one way and their values another.
    expect([...src.matchAll(/className=\{LIST_GRID_ROW_CLASS\}/g)].length).toBeGreaterThanOrEqual(2);
  });

  it.each(PAGES)('%s collapses rather than scrolls, because its rows expand', (_name, src) => {
    expect(src).toContain("listScrollerClass('collapse')");
    expect(src).toContain('className={LIST_MIN_WIDTH_CLASS}');
  });
});

// #1011 stage 3 — the first batch of card lists, each of which restated its
// column widths in two places (a `rowStyle` flex row and a header band) until it
// adopted the one declaration the three grid lists of stage 2 already use. They
// are asserted as a batch rather than one bespoke test apiece, because the whole
// point of the stage is that they are no longer eight different shapes.
describe('the flex-row lists stage 3 converted are on it', () => {
  const PAGES: Array<[string, string]> = [
    ['Promotions', readPage('promotions')],
    ['Membership Plans', readPage('plans')],
    ['Activities', readPage('activity-types')],
    ['Exercises', readPage('exercises')],
    ['Spaces', readPage('spaces')],
    ['Centers', readPage('centers')],
    ['Staff', readPage('staff')],
    ['Professional Services', readPage('professional-services')],
  ];

  it.each(PAGES)('%s declares what every column is on a phone', (_name, src) => {
    const columns = src.match(/const LIST_COLUMNS: ListColumn\[\] = \[[\s\S]*?\n\];/)?.[0] ?? '';
    expect(columns).not.toBe('');
    const keys = [...columns.matchAll(/\bkey: '/g)].length;
    expect(keys).toBeGreaterThan(0);
    expect([...columns.matchAll(/\bmobile: '/g)]).toHaveLength(keys);
    // One identity per row: never none, never two.
    expect([...columns.matchAll(/mobile: 'name'/g)]).toHaveLength(1);
    expect([...columns.matchAll(/mobile: 'actions'/g)]).toHaveLength(1);
  });

  it.each(PAGES)('%s reads its classes from listChrome rather than spelling them', (_name, src) => {
    expect(src).toContain('const CELL_CLASS = listCellClasses(LIST_COLUMNS);');
    expect(src).not.toMatch(/gd-list-/);
  });

  it.each(PAGES)('%s lays the header band and the row out from the same tracks', (_name, src) => {
    // Both halves wear the row class, and both grids are the declaration's —
    // the drift this stage removed was a header that sized its cells by hand.
    expect([...src.matchAll(/className=\{LIST_GRID_ROW_CLASS\}/g)].length).toBeGreaterThanOrEqual(2);
    expect([...src.matchAll(/gridTemplateColumns: LIST_GRID_COLUMNS/g)].length).toBeGreaterThanOrEqual(2);
    expect(src).toContain('const LIST_GRID_COLUMNS = LIST_COLUMNS');
  });

  it.each(PAGES)('%s collapses rather than scrolls, because its rows expand', (_name, src) => {
    expect(src).toContain("listScrollerClass('collapse')");
    expect(src).toContain('className={LIST_MIN_WIDTH_CLASS}');
    expect(src).toContain('const LIST_MIN_WIDTH =');
  });

  it.each(PAGES)('%s keeps the full name reachable where it truncates', (_name, src) => {
    // A pinned, truncated identity is only readable if the cell carries the
    // whole value — the API-side gate gives the same rule to every grid list.
    expect(src).toMatch(/className=\{CELL_CLASS\.name\}[^>]*title=\{/);
  });

  it.each(PAGES)('%s gives every declared column a cell that reaches it', (_name, src) => {
    // The failure mode this stage removed was a row whose cells had never been
    // asked what they are: a cell with no class is a cell the sheet cannot
    // hide, so it would survive on a phone and squeeze the name back to zero.
    const columns = src.match(/const LIST_COLUMNS: ListColumn\[\] = \[[\s\S]*?\n\];/)?.[0] ?? '';
    const keys = [...columns.matchAll(/\bkey: '([a-z_]+)'/g)].map((m) => m[1]);
    for (const key of keys) {
      expect(src, `no cell is keyed to the ${key} column`).toContain(`CELL_CLASS.${key}`);
    }
  });
});

// #1011 stage 4 — the remaining eight card lists, which completes the adoption:
// every list in the Admin app lays its rows out from one `LIST_COLUMNS`
// declaration now. Three of these eight carry **no header band** (Themes and the
// two Nutrition plan lists), so there is nothing for their tracks to fall out of
// line with — adding one would be the desktop change §4 rules out — and the
// batch therefore says per page whether a band exists rather than assuming one.
describe('the flex-row lists stage 4 converted are on it', () => {
  interface Stage4Page {
    name: string;
    src: string;
    /** A list with a header band lays both halves out from the declaration. */
    headerBand: boolean;
  }

  const PAGES: Stage4Page[] = [
    // #3334 stage 2: its declaration moved beside the page, shared with Cordel's Base list.
    {
      name: 'Training Plan Templates',
      src: readPage('training-plan-templates')
        + stripComments(readFileSync(join(APP_DIR, 'training-plan-templates', 'TemplateRowCells.tsx'), 'utf-8'))
        // #3933: the row and its inline forms moved to TemplateEditorRow, shared with Cordel.
        + stripComments(readFileSync(join(APP_DIR, 'training-plan-templates', 'TemplateEditorRow.tsx'), 'utf-8')),
      headerBand: true,
    },
    // #3335 stage 2: its declaration moved beside the page, shared with Cordel's Base list.
    {
      name: 'Workout Templates',
      src: readPage('workout-templates')
        + stripComments(readFileSync(join(APP_DIR, 'workout-templates', 'WorkoutTemplateRowCells.tsx'), 'utf-8')),
      headerBand: true,
    },
    { name: 'Gyms', src: readPage('system', 'gyms'), headerBand: true },
    { name: 'Taxes', src: readPage('financials', 'taxes'), headerBand: true },
    { name: 'Payment Providers', src: readPage('cordel', 'payment-providers'), headerBand: true },
    { name: 'Themes', src: readPage('themes'), headerBand: false },
    { name: 'Nutrition Plans', src: readPage('nutrition', 'nutrition-plans'), headerBand: false },
    // #4433: the declaration and the row moved beside the page, shared with Cordel's Base list.
    {
      name: 'Nutrition Plan Templates',
      src: readPage('nutrition', 'nutrition-plan-templates')
        + stripComments(readFileSync(join(APP_DIR, 'nutrition', 'nutrition-plan-templates', 'NutritionPlanTemplateRows.tsx'), 'utf-8')),
      headerBand: false,
    },
  ];

  const each = PAGES.map((p) => [p.name, p] as [string, Stage4Page]);

  it.each(each)('%s declares what every column is on a phone', (_name, { src }) => {
    const columns = src.match(/const LIST_COLUMNS: ListColumn\[\] = \[[\s\S]*?\n\];/)?.[0] ?? '';
    expect(columns).not.toBe('');
    const keys = [...columns.matchAll(/\bkey: '/g)].length;
    expect(keys).toBeGreaterThan(0);
    expect([...columns.matchAll(/\bmobile: '/g)]).toHaveLength(keys);
    // One identity per row: never none, never two.
    expect([...columns.matchAll(/mobile: 'name'/g)]).toHaveLength(1);
    expect([...columns.matchAll(/mobile: 'actions'/g)]).toHaveLength(1);
  });

  it.each(each)('%s reads its classes from listChrome rather than spelling them', (_name, { src }) => {
    expect(src).toContain('const CELL_CLASS = listCellClasses(LIST_COLUMNS);');
    expect(src).not.toMatch(/gd-list-/);
  });

  it.each(each)('%s lays its rows out from the declaration\u2019s own tracks', (_name, { src, headerBand }) => {
    expect(src).toContain('const LIST_GRID_COLUMNS = LIST_COLUMNS');
    // A band is the second half of the same declaration, so a list that has one
    // wears the row class and the tracks twice — which is the drift these
    // conversions removed. A list with no band has one of each and no second
    // place to disagree with.
    const expected = headerBand ? 2 : 1;
    expect([...src.matchAll(/className=\{LIST_GRID_ROW_CLASS\}/g)].length).toBeGreaterThanOrEqual(expected);
    expect([...src.matchAll(/gridTemplateColumns: LIST_GRID_COLUMNS/g)].length).toBeGreaterThanOrEqual(expected);
  });

  it.each(each)('%s collapses rather than scrolls, because its rows expand', (_name, { src }) => {
    expect(src).toContain("listScrollerClass('collapse')");
    expect(src).toContain('className={LIST_MIN_WIDTH_CLASS}');
    expect(src).toContain('const LIST_MIN_WIDTH =');
  });

  it.each(each)('%s keeps the full name reachable where it truncates', (_name, { src }) => {
    expect(src).toMatch(/className=\{CELL_CLASS\.name\}[^>]*title=\{/);
  });

  it.each(each)('%s gives every declared column a cell that reaches it', (_name, { src }) => {
    const columns = src.match(/const LIST_COLUMNS: ListColumn\[\] = \[[\s\S]*?\n\];/)?.[0] ?? '';
    const keys = [...columns.matchAll(/\bkey: '([a-z_]+)'/g)].map((m) => m[1]);
    for (const key of keys) {
      expect(src, `no cell is keyed to the ${key} column`).toContain(`CELL_CLASS.${key}`);
    }
  });

  it('keeps the Member beside the name where the list is member-related (`Q1`)', () => {
    // Nutrition Plans is the one list in this batch assigned to a Member, and
    // `Q1`'s own exception keeps that name on the phone beside the plan's.
    const src = readPage('nutrition', 'nutrition-plans');
    const columns = src.match(/const LIST_COLUMNS: ListColumn\[\] = \[[\s\S]*?\n\];/)?.[0] ?? '';
    expect(columns).toMatch(/key: 'member', width: \d+, grow: \d+, mobile: 'keep'/);
  });
});

