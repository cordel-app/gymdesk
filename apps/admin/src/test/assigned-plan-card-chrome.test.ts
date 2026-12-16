import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  ASSIGNED_PLAN_CONFIGURATION_SECTIONS,
  ASSIGNED_PLAN_SECTION_ORDER,
} from '../components/assignedPlan/assignedPlanProfile';
import {
  cardDetailLabelStyle,
  cardDetailRowStyle,
  cardSectionDividedStyle,
  cardSectionLabelStyle,
  cardSectionStyle,
} from '../components/formChrome';

// Regression tests for #924 stage 5 — the Assigned Plan card's own chrome,
// section order and read-only/Edit split.
//
// §1: "Do not create a separate visual system for Assigned Plans." Stages 1–4
// brought the benefit grids, the Example Timeline and the Billing Event
// Simulation onto the shared components; what was left was the card itself —
// four files with their own section header, their own `Label: Value` row at a
// different label width from the Membership Plan card's, a `#111` Save button no
// Theme could reach, a lilac text link for the section `Edit` action, and every
// write control reachable straight from the read-only card, which #797/#897
// forbid.
//
// This repo has no component-test infra for apps/admin (see docs/architecture.md's
// TL;DR), so — like member-card-chrome.test.ts (#929) — the shared styles are
// asserted directly and the wiring is pinned by scanning the sources.

const SRC = join(__dirname, '..');
const LOCALES_DIR = join(SRC, '..', 'locales', 'base');
const ASSIGNED_PLANS_DIR = join(SRC, 'components', 'assignedPlan');
const LOCALE_CODES = ['en', 'es', 'ca'] as const;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function read(file: string): string {
  return stripComments(readFileSync(join(ASSIGNED_PLANS_DIR, file), 'utf-8'));
}

/** Every file the Assigned Plan card is built from. */
const CARD_FILES = [
  'AssignedPlanExpandedRow.tsx',
  'AssignedPlanConfiguration.tsx',
  'AssignedPlanPromotions.tsx',
  // #4479 — Plan History, the card's last section.
  'AssignedPlanHistory.tsx',
] as const;

const sources = new Map(CARD_FILES.map((f) => [f, read(f)] as const));
const rowSrc = sources.get('AssignedPlanExpandedRow.tsx')!;
const configSrc = sources.get('AssignedPlanConfiguration.tsx')!;
const promotionsSrc = sources.get('AssignedPlanPromotions.tsx')!;

function namespace(code: string): Record<string, string> {
  const messages = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
  return (messages.assigned_plans_page ?? {}) as Record<string, string>;
}

describe('#924 stage 5: the section order is a declaration, not the JSX', () => {
  it('covers every file the card is built from', () => {
    // A section file added later must be listed above, or it can quietly grow
    // another copy of the chrome and never be noticed.
    const present = readdirSync(ASSIGNED_PLANS_DIR).filter((f) => f.endsWith('.tsx'));
    const unlisted = present.filter(
      // #958 moved these out of the page directory into
      // `components/assignedPlan/`, shared with the Member card. A modal and
      // the dialog that loads one are not sections of the card, and neither is
      // the list that expands into it (#1051's `AssignedPlansTable`) — it has
      // its own gate in member-assigned-plans-list.test.ts.
      (f) => !f.endsWith('Modal.tsx') && !f.endsWith('Dialog.tsx') && !f.endsWith('Table.tsx')
        && !CARD_FILES.includes(f as any),
    );
    expect(unlisted, 'Assigned Plan card file not covered by this test').toEqual([]);
  });

  it('lists the Membership Plan card\'s order plus the three things only an assignment has', () => {
    expect([...ASSIGNED_PLAN_SECTION_ORDER]).toEqual([
      'section_members',
      'section_pricing',
      'section_billing_duration',
      'section_membership_fee_benefit',
      'benefits_oneoff',
      'benefits_session',
      'benefits_period',
      // #2657 — the plan's Promotions, each drawn once below Period Benefits.
      'section_plan_promotions',
      // #4206 stage 4 — the Merchandise the plan includes and its delivery.
      'section_merchandise',
      'section_fee_simulation',
      'section_billing_forecast',
      // #4479 — the assignment's earlier versions, at the very bottom.
      'section_plan_history',
    ]);
  });

  it('keeps the two simulations adjacent, fee first (neither grows into the other)', () => {
    const fee = ASSIGNED_PLAN_SECTION_ORDER.indexOf('section_fee_simulation');
    const forecast = ASSIGNED_PLAN_SECTION_ORDER.indexOf('section_billing_forecast');
    expect(forecast).toBe(fee + 1);
  });

  it('gives AssignedPlanConfiguration a contiguous slice of that order', () => {
    // Contiguity is what makes the flat order true of the rendered card: the
    // five snapshot sections are rendered by one component, between PRICING and
    // the applied Promotions.
    const first = ASSIGNED_PLAN_SECTION_ORDER.indexOf(ASSIGNED_PLAN_CONFIGURATION_SECTIONS[0]);
    expect(first).toBeGreaterThan(-1);
    expect(
      ASSIGNED_PLAN_SECTION_ORDER.slice(first, first + ASSIGNED_PLAN_CONFIGURATION_SECTIONS.length),
    ).toEqual([...ASSIGNED_PLAN_CONFIGURATION_SECTIONS]);
  });

  it('renders the row\'s own sections in the declared order', () => {
    const owned = ASSIGNED_PLAN_SECTION_ORDER.filter(
      (key) => !ASSIGNED_PLAN_CONFIGURATION_SECTIONS.includes(key as never),
    );
    const positions = owned.map((key) => {
      const at = rowSrc.indexOf(`t('${key}')`);
      expect(at, `the expanded row does not render ${key}`).toBeGreaterThan(-1);
      return at;
    });
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('mounts the snapshot sections where the declaration puts them', () => {
    const pricing = rowSrc.indexOf("t('section_pricing')");
    const configuration = rowSrc.indexOf('<AssignedPlanConfiguration');
    expect(configuration).toBeGreaterThan(pricing);
    // #2478 — the separate Promotions section is gone.
    expect(rowSrc).not.toContain("t('section_promotions')");
  });

  it('renders the five snapshot sections in the declared order too', () => {
    // The first two are rendered one by one and the three benefit kinds from
    // `BENEFIT_SECTIONS`, so the rendered order is the two markers followed by
    // that list's own order. Scanned from the component's `return`, since the
    // keys also appear in the declaration above it.
    const jsx = configSrc.slice(configSrc.indexOf('  return ('));
    const markers = [
      "label={t('section_billing_duration')}",
      "label={t('section_membership_fee_benefit')}",
      'BENEFIT_SECTIONS.map(',
      "label={t('section_plan_promotions')}",
    ].map((marker) => {
      const at = jsx.indexOf(marker);
      expect(at, `the configuration does not render ${marker}`).toBeGreaterThan(-1);
      return at;
    });
    expect(markers).toEqual([...markers].sort((a, b) => a - b));

    const rendered = [...configSrc.matchAll(/titleKey: '(benefits_\w+)'/g)].map((m) => m[1]);
    expect(rendered).toEqual(
      ASSIGNED_PLAN_CONFIGURATION_SECTIONS.filter((key) => key.startsWith('benefits_')),
    );
  });

  it('drops the nested heading the Plan card has no counterpart for', () => {
    // The five sections above used to sit under one `MEMBERSHIP PLAN
    // CONFIGURATION` label, a level of structure §1 forbids.
    expect(rowSrc).not.toContain('section_configuration');
    for (const code of LOCALE_CODES) {
      expect(
        namespace(code).section_configuration,
        `${code}.json still carries assigned_plans_page.section_configuration`,
      ).toBeUndefined();
    }
  });
});

describe('#924 stage 5: one declaration of the chrome (#929)', () => {
  it('renders every section through the shared CardSection', () => {
    for (const file of ['AssignedPlanExpandedRow.tsx', 'AssignedPlanConfiguration.tsx'] as const) {
      const src = sources.get(file)!;
      expect(src, `${file} does not import CardSection`)
        .toContain("import { CardSection } from '@/components/CardSection'");
      expect(src).toContain('<CardSection');
    }
  });

  it('declares no section header, field pair, control box or card border of its own', () => {
    for (const [file, src] of sources) {
      // The section header's own numbers (`cardSectionLabelStyle`).
      expect(src, `${file} restates the section header`).not.toMatch(/fontSize: 11,\s*fontWeight: 700/);
      // The 140px `Label: Value` row the card had three copies of.
      expect(src, `${file} restates the detail row`).not.toContain('minWidth: 140');
      // The control box's own border (`formControlStyle`).
      expect(src, `${file} restates the input border`).not.toContain("border: '1px solid #d1d5db'");
      // And a card's own border (`innerCardStyle` / `cardSurfaceStyle`).
      expect(src, `${file} restates the card border`).not.toContain("border: '1px solid #e8e8ed'");
      // A section header or a label/value pair of its own.
      for (const local of ['function Section(', 'function SectionHeader(', 'function Field(', 'function DetailRow(']) {
        expect(src, `${file} declares its own ${local}`).not.toContain(local);
      }
    }
  });

  it('takes a primary action from the Theme rather than a colour of its own', () => {
    for (const [file, src] of sources) {
      expect(src, `${file} hardcodes a button colour`).not.toContain("'#6c63ff'");
      expect(src, `${file} hardcodes a button colour`).not.toContain("'#111'");
    }
    // The section editors' Save, and the inline Add of a product.
    expect(configSrc).toContain('primaryBtnSmall()');
    for (const src of [configSrc]) {
      expect(src).toMatch(/import \{[^}]*\bprimaryBtnSmall\b[^}]*\} from '@\/components\/ui'/);
      expect(src).toContain('secondaryBtnSmall');
    }
  });

  it('separates each section from the one above it, and the first from nothing', () => {
    // #929 §4: the hairline is the card's own themed border, and it belongs to
    // every section but the first — which is the one the row marks.
    expect(cardSectionStyle.borderTop).toBeUndefined();
    expect(cardSectionDividedStyle.borderTop).toBe('1px solid var(--gd-card-border, #e8e8ed)');
    expect(rowSrc).toContain("label={t('section_members')} first");
    expect((rowSrc.match(/\bfirst\b/g) ?? []).length).toBe(1);
  });

  it('lines the card\'s values up with the Membership Plan card\'s', () => {
    // The Plan card's own numbers (#547): a 200px label beside a 13.5px value.
    expect(cardDetailLabelStyle.width).toBe(200);
    expect(cardDetailRowStyle.fontSize).toBe(13.5);
  });

  it('keeps the shared pieces presentational — no endpoint, no permission, no key', () => {
    for (const file of ['CardSection.tsx', 'CardDetailRow.tsx'] as const) {
      const src = stripComments(readFileSync(join(SRC, 'components', file), 'utf-8'));
      expect(src, `${file} resolves a locale key`).not.toContain('useTranslations');
      expect(src, `${file} names an endpoint`).not.toContain('apiFetch');
      expect(src, `${file} decides a permission`).not.toContain('canWrite');
    }
    // The section label itself still comes from the page's own namespace.
    expect(cardSectionLabelStyle.textTransform).toBe('uppercase');
  });
});

describe('#924 stage 5: expanding reads, ⋮ → Edit writes (#797/#897)', () => {
  it('makes the context menu the single entry point into Edit mode, and out of it', () => {
    expect(rowSrc).toContain('const [isEditing, setIsEditing] = useState(startEditing)');
    // #4073: the item lives on the collapsed row's own `⋮` and toggles the body.
    const tableSrc = read('AssignedPlansTable.tsx');
    const actionsSrc = read('assignedPlanActions.ts');
    expect(tableSrc).toContain("key === 'edit' && editing ? t('action_done_editing')");
    expect(rowSrc).toContain("case 'edit': setIsEditing((v) => !v); break;");
    // A terminal assignment has nothing to edit, so the action is not offered.
    expect(actionsSrc).toContain('EDITABLE_STATUSES.includes(status)');
  });

  it('hands the card\'s flag to every section that can write', () => {
    // #958: the one flag every writable section asks is `editing`, which is
    // `isEditing` only when the body is not embedded — the Member card's
    // expansion renders no ⋮, so it can never be in Edit mode.
    expect(rowSrc).toContain('const editing = !hostEmbedded && isEditing');
    expect(rowSrc).toContain('cardEditing={editing}');
    expect((rowSrc.match(/cardEditing=\{editing\}/g) ?? []).length).toBe(2);
    expect(rowSrc).toContain('editing={editing}');
  });

  it('has no section Edit button outside Edit mode — absent, not disabled', () => {
    expect(configSrc).toContain('const editable = cardEditing && canWrite && EDITABLE_STATUSES.includes(planStatus)');
    expect(configSrc).toMatch(/function editButton[\s\S]{0,120}if \(!editable\) return null/);
    // And inside it, the one shared subsection action (#901).
    expect(configSrc).toContain("import { SectionEditButton } from '@/components/SectionEditButton'");
    expect(configSrc).toContain('<SectionEditButton');
    expect(configSrc, 'the section Edit action is styled by the page again').not.toContain('linkBtn');
  });

  it('renders no write control on the read-only card', () => {
    // The applied Promotions' revoke/re-apply checkbox (#2478: drawn under
    // each Product, still absent outside Edit mode)…
    expect(promotionsSrc).toMatch(/if \(!gate\.cardEditing\) return null;\s*const standing[\s\S]*<input/);
  });

  it('closes every section editor when the mode is left (#897)', () => {
    expect(configSrc).toMatch(/if \(!cardEditing\) cancelEdit\(\)/);
  });
});

// #4268 — the expanded body is the themed card surface, not the DataTable's
// `--gd-app-bg` expanded row, and its text reads the Theme's text roles.
describe('#4268: the expanded Assigned Plan is a themed card', () => {
  it('wraps the body in the shared card surface', () => {
    expect(rowSrc).toMatch(/const panel: React\.CSSProperties = \{ \.\.\.cardSurfaceStyle/);
    expect(rowSrc).not.toContain('--gd-app-bg');
  });

  it('spells no fixed text colour in the card files or the Draft beneficiaries editor', () => {
    const files = [...sources.values(), read('DraftBeneficiariesEditor.tsx')];
    for (const src of files) expect(src).not.toMatch(/color: '#[0-9a-fA-F]{3,6}'/);
  });

  it('reads the card section heading and muted text from the Theme', () => {
    expect(cardSectionLabelStyle.color).toBe('var(--gd-text-muted, #888)');
  });
});
