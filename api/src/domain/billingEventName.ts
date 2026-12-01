// #2940 — the one place a Billing Event's name is decided.
//
// Pure: the writers (`ensureInitialEvent()`, `materialiseScheduledEvents()`, the
// one-time purchase paths) read the facts and store what this answers in
// `billing_events.name`, once, when the event is created. Nothing here prices,
// schedules or reads the database.

/** English month names, the fallback of `localizedMonthName()`. */
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export const INITIAL_ENGAGEMENT_NAME = 'Initial Engagement';

/** The column's width (`VARCHAR(255)`); a longer name is cut, never refused. */
const MAX_NAME_LENGTH = 255;

const clip = (s: string) => (s.length > MAX_NAME_LENGTH ? s.slice(0, MAX_NAME_LENGTH) : s);

/** `YYYY-MM-DD` (or a longer ISO string) → its parts, read as a calendar date. */
function dateParts(date: string): { y: string; m: number; d: string } {
  const [y, m, d] = date.slice(0, 10).split('-');
  return { y, m: Number(m), d };
}

/** `dd/mm/yyyy`, the ticket's spelling, whatever the gym's display format. */
export function ddmmyyyy(date: string): string {
  const { y, m, d } = dateParts(date);
  return `${d}/${String(m).padStart(2, '0')}/${y}`;
}

const prefixed = (gymName: string, rest: string) => clip(gymName.trim() ? `${gymName.trim()} - ${rest}` : rest);

/** #3727 — the separator between the parts of a scheduled event's name. */
export const SCHEDULED_NAME_SEPARATOR = ' · ';

/** #3727 — month names per language; a locale outside the list takes English's. */
const LOCALIZED_MONTHS: Record<string, readonly string[]> = {
  en: MONTHS,
  es: ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'],
  ca: ['Gener', 'Febrer', 'Març', 'Abril', 'Maig', 'Juny',
    'Juliol', 'Agost', 'Setembre', 'Octubre', 'Novembre', 'Desembre'],
};

/** The billing date's month, in `locale` (`es-ES` reads as `es`); English when unknown. */
export function localizedMonthName(date: string, locale?: string | null): string {
  const primary = String(locale ?? '').toLowerCase().split('-')[0];
  const months = LOCALIZED_MONTHS[primary] ?? MONTHS;
  return months[dateParts(date).m - 1] ?? '';
}

/** #3727 — the word after the count of a multi-line event (`5 Services`). */
const SERVICES_WORD: Record<string, string> = { en: 'Services', es: 'Servicios', ca: 'Serveis' };

/** One line of a Billing Event, as far as its name is concerned: what it is and what it charges. */
export interface NamedEventLine {
  /** The Product's name, or the Plan's for a Membership Fee line. */
  name: string;
  /** What the line charges (VAT-inclusive); a line charging nothing is not counted. */
  amount: number;
}

/** A line charges something when its amount is at least a cent either way. */
const charges = (l: NamedEventLine) => Math.abs(Number(l.amount) || 0) >= 0.005;

/**
 * #3727 — a scheduled (or simulated) obligation, named for what it bills:
 * `Gym · Month · Item` when exactly one line charges something (a Membership Fee
 * line names its Plan, a Product line its Product whatever its quantity), else
 * `Gym · Month · N Services` with N the lines that charge something, each once.
 * When no line charges anything (a fully waived or free date, which a simulation
 * still shows), the lines present are counted instead, so the name still says
 * what the date carries. The month is the billing date's, in `locale`.
 */
export function scheduledEventName(input: {
  gymName: string;
  billingDate: string;
  lines: NamedEventLine[];
  locale?: string | null;
}): string {
  const { gymName, billingDate, locale } = input;
  const charging = input.lines.filter(charges);
  const counted = charging.length > 0 ? charging : input.lines;
  const parts = [gymName.trim(), localizedMonthName(billingDate, locale)];
  if (counted.length === 1) parts.push(String(counted[0].name ?? '').trim());
  else if (counted.length > 1) {
    const primary = String(locale ?? '').toLowerCase().split('-')[0];
    parts.push(`${counted.length} ${SERVICES_WORD[primary] ?? SERVICES_WORD.en}`);
  }
  return clip(parts.filter((p) => p !== '').join(SCHEDULED_NAME_SEPARATOR));
}

/** What one purchase newly adds (§4, §5: never what the member already holds). */
export interface PurchaseItems {
  plans: string[];
  products: string[];
}

/**
 * A ProductSet purchase or a one-time purchase (§4): one product → its name,
 * one plan → its name, anything else → `Compra dd/mm/yyyy` on the purchase date.
 */
export function purchaseEventName(input: { gymName: string; purchaseDate: string; items: PurchaseItems }): string {
  const { gymName, purchaseDate, items } = input;
  const count = items.plans.length + items.products.length;
  if (count === 1) return prefixed(gymName, (items.plans[0] ?? items.products[0]).trim());
  return prefixed(gymName, `Compra ${ddmmyyyy(purchaseDate)}`);
}

/**
 * The initial event of a ProductSet version (§1, §4, §5). The member's first
 * configuration with a plan, and any version that modifies a plan they already
 * hold, is `Initial Engagement` (§1 takes precedence); otherwise the version is a
 * purchase named from what it adds. A version that adds nothing nameable (a
 * quantity change on a held Product) is a modification too.
 */
export function initialEventName(input: {
  gymName: string;
  purchaseDate: string;
  /** The version has no predecessor and carries a Membership Plan. */
  firstEngagement: boolean;
  /** The version edits, replaces or removes a plan its predecessor carried. */
  modifiesPlan: boolean;
  added: PurchaseItems;
}): string {
  if (input.firstEngagement || input.modifiesPlan) return INITIAL_ENGAGEMENT_NAME;
  if (input.added.plans.length + input.added.products.length === 0) return INITIAL_ENGAGEMENT_NAME;
  return purchaseEventName({ gymName: input.gymName, purchaseDate: input.purchaseDate, items: input.added });
}

/**
 * #3045 — the name a *simulated* Billing Event carries: the existing naming
 * rules, not a second convention. A date the projection marks as the initial
 * payment is `Initial Engagement`; every other date is a scheduled obligation,
 * named by `scheduledEventName()` from its own lines (#3727), exactly as the
 * persisted event of that date is.
 */
export function simulatedEventNames(
  dates: { date: string; kind?: string | null; lines?: { label: string; actual_charge: number }[] }[],
  gymName: string,
  locale?: string | null,
): (string | null)[] {
  return dates.map((group) => {
    if (group.kind === 'initial_payment') return INITIAL_ENGAGEMENT_NAME;
    return scheduledEventName({
      gymName,
      billingDate: group.date,
      lines: (group.lines ?? []).map((l) => ({ name: l.label, amount: l.actual_charge })),
      locale,
    });
  });
}
