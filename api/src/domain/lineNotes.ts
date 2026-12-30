/**
 * #4853 — the notes the Initial Payment Summary shows with a line, kept on its Billing Event Line and
 * printed beneath it on receipts and invoices. #4855 — a future payment's lines keep and print them too.
 *
 * `chargeLineNotes()` takes the facts from `initialPaymentBreakdown()`, the very reading the
 * Summary draws, so a stored note cannot differ from the one staff saw; nothing is priced here. The
 * Admin words them with its own locale files. A document has no locale files, so `TEXT` restates
 * those messages, key for key, and `line-notes.unit.test.ts` fails when one drifts.
 *
 * The treatments (Benefit / Promotion / Manual adjustment) are notes too, but they already have their
 * own rows (`billing_event_line_reasons`): `documentLineNotes()` takes them beside the stored facts.
 *
 * Pure.
 */
import type { InvoiceLanguage } from './billingInvoice';
import type { BillingEventLineRow, LineReason } from './billingEventLines';
import { chargeLineView, initialPaymentBreakdown, type InitialPaymentLine } from './checkoutSummary';
import { formatGymAmount, formatGymDate, formatGymDateOnly, type GymLocalization } from './gymLocalization';
import { INITIAL_PAYMENT_WAIVE_CODE } from './initialPaymentWaiver';

/** The Summary's own fields its notes are worded from; `null` / `false` where it showed none. */
export type LineNotes = Pick<InitialPaymentLine,
  'fee_split' | 'effective_date' | 'scheduled_amount' | 'prepaid' | 'waived'
  | 'prepaid_periods' | 'prepaid_cadence' | 'prepaid_breakdown' | 'session_allowance' | 'proration'>;

/** The notes of a charge line, an initial or a scheduled one, as the Summary words them; `null` when it has none. */
export function chargeLineNotes(line: BillingEventLineRow): LineNotes | null {
  const [l] = initialPaymentBreakdown([chargeLineView(line)], null).lines;
  if (!l.fee_split && !l.effective_date && !l.prepaid_periods && !l.prepaid_breakdown
    && !l.session_allowance && !l.proration) return null;
  return {
    fee_split: l.fee_split, effective_date: l.effective_date, scheduled_amount: l.scheduled_amount,
    prepaid: l.prepaid, waived: l.waived,
    prepaid_periods: l.prepaid_periods, prepaid_cadence: l.prepaid_cadence,
    prepaid_breakdown: l.prepaid_breakdown, session_allowance: l.session_allowance, proration: l.proration,
  };
}

/** The stored column as a reader received it (the driver parses JSON; a raw string is parsed here). */
export function storedLineNotes(raw: unknown): LineNotes | null {
  const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return v && typeof v === 'object' ? v as LineNotes : null;
}

// ── The notes as a document prints them ─────────────────────────────────────

/** The Admin's messages (`members.*`, `billing_frequency.*` and `billing_events_page.line_prepaid`), word for word. */
export const LINE_NOTE_TEXT: Record<InvoiceLanguage, Record<string, string>> = {
  en: {
    checkout_discount_percent: '{percent}% discount',
    checkout_discount_direct: 'discount',
    checkout_reason_type_benefit: 'Benefit',
    checkout_reason_type_discount: 'Promotion',
    checkout_reason_promotion: '{name} — {benefit} ({duration})',
    checkout_reason_promotion_benefit_free: 'Free',
    checkout_reason_promotion_benefit_percent: '{percent}% discount',
    checkout_reason_promotion_benefit_fixed_discount: 'Fixed discount',
    checkout_reason_promotion_benefit_fixed_price: 'Fixed price',
    checkout_reason_promotion_benefit_discount: 'Discount',
    checkout_reason_promotion_duration_once: 'once',
    checkout_reason_promotion_duration_week: '{count, plural, one {# week} other {# weeks}}',
    checkout_reason_promotion_duration_four_weeks: '{count} × 4 weeks',
    checkout_reason_promotion_duration_month: '{count, plural, one {# month} other {# months}}',
    checkout_reason_promotion_duration_year: '{count, plural, one {# year} other {# years}}',
    checkout_reason_type_manual_adjustment: 'Manual adjustment',
    checkout_reason_manual_waive: 'Waive',
    checkout_reason_manual_percent: '{percent}% discount',
    checkout_reason_manual_fixed_discount: '{amount} fixed discount',
    checkout_reason_manual_fixed_price: 'Fixed price {amount}',
    checkout_reason_manual_fixed_discount_plain: 'Fixed discount',
    checkout_reason_manual_fixed_price_plain: 'Fixed price',
    checkout_reason_type_initial_payment: 'Initial payment',
    checkout_reason_initial_payment_waived: 'waived',
    checkout_reason_detail_waive: 'waive',
    checkout_future_scheduled: 'Starts on {date}: {amount} will be charged then',
    checkout_future_prepaid: 'Starts on {date}: {amount} is collected now',
    checkout_future_waived: 'Starts on {date}: the {amount} due then is waived',
    checkout_split_prorated: 'Prorated period {start} – {end}: {days} of {period} days · {amount}',
    checkout_line_proration_label: 'Proration',
    checkout_line_proration_detail: '{days} of {period} days',
    checkout_line_allowance: '{quantity, plural, one {# session} other {# sessions}} = {perRenewal} per {frequency} across this {period} billing period',
    checkout_allowance_frequency_week: 'week',
    checkout_allowance_frequency_four_weeks: '4 weeks',
    checkout_allowance_frequency_month: 'month',
    checkout_allowance_frequency_year: 'year',
    checkout_allowance_period_week: 'weekly',
    checkout_allowance_period_four_weeks: '4-week',
    checkout_allowance_period_month: 'monthly',
    checkout_allowance_period_year: 'yearly',
    checkout_split_prepaid: 'Full prepaid periods ({periods}) {start} – {end}, separate from the prorated period · {amount}',
    checkout_reason_detail_fixed_price: 'fixed price',
    checkout_reason_detail_fixed_discount: 'fixed discount',
    prepaid_month: '{count, plural, one {# month} other {# months}} pre-payment',
    prepaid_week: '{count, plural, one {# week} other {# weeks}} pre-payment',
    prepaid_year: '{count, plural, one {# year} other {# years}} pre-payment',
    prepaid_four_weeks: '{count} × 4 weeks pre-payment',
    breakdown_plan_waiver: '{count, plural, one {# free Plan period} other {# free Plan periods}}',
    breakdown_promotion: '{count, plural, one {# prepaid period} other {# prepaid periods}} at Promotion price ({amount})',
    breakdown_regular: '{count, plural, one {# prepaid period} other {# prepaid periods}} at regular price ({amount})',
    prepaid_periods: '{count, plural, one {# period} other {# periods}} pre-payment',
    line_prepaid: 'Pre-paid on {date}: {amount} (Billing Event #{event})',
  },
  es: {
    checkout_discount_percent: '{percent}% de descuento',
    checkout_discount_direct: 'descuento',
    checkout_reason_type_benefit: 'Beneficio',
    checkout_reason_type_discount: 'Promoción',
    checkout_reason_promotion: '{name} — {benefit} ({duration})',
    checkout_reason_promotion_benefit_free: 'Gratis',
    checkout_reason_promotion_benefit_percent: '{percent}% de descuento',
    checkout_reason_promotion_benefit_fixed_discount: 'Descuento fijo',
    checkout_reason_promotion_benefit_fixed_price: 'Precio fijo',
    checkout_reason_promotion_benefit_discount: 'Descuento',
    checkout_reason_promotion_duration_once: 'una vez',
    checkout_reason_promotion_duration_week: '{count, plural, one {# semana} other {# semanas}}',
    checkout_reason_promotion_duration_four_weeks: '{count} × 4 semanas',
    checkout_reason_promotion_duration_month: '{count, plural, one {# mes} other {# meses}}',
    checkout_reason_promotion_duration_year: '{count, plural, one {# año} other {# años}}',
    checkout_reason_type_manual_adjustment: 'Ajuste manual',
    checkout_reason_manual_waive: 'Exención',
    checkout_reason_manual_percent: '{percent}% de descuento',
    checkout_reason_manual_fixed_discount: 'Descuento fijo de {amount}',
    checkout_reason_manual_fixed_price: 'Precio fijo {amount}',
    checkout_reason_manual_fixed_discount_plain: 'Descuento fijo',
    checkout_reason_manual_fixed_price_plain: 'Precio fijo',
    checkout_reason_type_initial_payment: 'Pago inicial',
    checkout_reason_initial_payment_waived: 'exento',
    checkout_reason_detail_waive: 'exención',
    checkout_future_scheduled: 'Empieza el {date}: entonces se cobrarán {amount}',
    checkout_future_prepaid: 'Empieza el {date}: se cobran {amount} ahora',
    checkout_future_waived: 'Empieza el {date}: se eximen los {amount} de esa fecha',
    checkout_split_prorated: 'Periodo prorrateado {start} – {end}: {days} de {period} días · {amount}',
    checkout_line_proration_label: 'Prorrateo',
    checkout_line_proration_detail: '{days} de {period} días',
    checkout_line_allowance: '{quantity, plural, one {# sesión} other {# sesiones}} = {perRenewal} por {frequency} en este periodo de facturación {period}',
    checkout_allowance_frequency_week: 'semana',
    checkout_allowance_frequency_four_weeks: '4 semanas',
    checkout_allowance_frequency_month: 'mes',
    checkout_allowance_frequency_year: 'año',
    checkout_allowance_period_week: 'semanal',
    checkout_allowance_period_four_weeks: 'de 4 semanas',
    checkout_allowance_period_month: 'mensual',
    checkout_allowance_period_year: 'anual',
    checkout_split_prepaid: 'Periodos completos prepagados ({periods}) {start} – {end}, aparte del periodo prorrateado · {amount}',
    checkout_reason_detail_fixed_price: 'precio fijo',
    checkout_reason_detail_fixed_discount: 'descuento fijo',
    prepaid_month: 'Prepago de {count, plural, one {# mes} other {# meses}}',
    prepaid_week: 'Prepago de {count, plural, one {# semana} other {# semanas}}',
    prepaid_year: 'Prepago de {count, plural, one {# año} other {# años}}',
    prepaid_four_weeks: 'Prepago de {count} × 4 semanas',
    breakdown_plan_waiver: '{count, plural, one {# periodo gratuito del Plan} other {# periodos gratuitos del Plan}}',
    breakdown_promotion: '{count, plural, one {# periodo prepagado} other {# periodos prepagados}} al precio de la promoción ({amount})',
    breakdown_regular: '{count, plural, one {# periodo prepagado} other {# periodos prepagados}} al precio habitual ({amount})',
    prepaid_periods: 'Prepago de {count, plural, one {# periodo} other {# periodos}}',
    line_prepaid: 'Prepagado el {date}: {amount} (evento de facturación n.º {event})',
  },
  ca: {
    checkout_discount_percent: '{percent}% de descompte',
    checkout_discount_direct: 'descompte',
    checkout_reason_type_benefit: 'Benefici',
    checkout_reason_type_discount: 'Promoció',
    checkout_reason_promotion: '{name} — {benefit} ({duration})',
    checkout_reason_promotion_benefit_free: 'Gratuït',
    checkout_reason_promotion_benefit_percent: '{percent}% de descompte',
    checkout_reason_promotion_benefit_fixed_discount: 'Descompte fix',
    checkout_reason_promotion_benefit_fixed_price: 'Preu fix',
    checkout_reason_promotion_benefit_discount: 'Descompte',
    checkout_reason_promotion_duration_once: 'un cop',
    checkout_reason_promotion_duration_week: '{count, plural, one {# setmana} other {# setmanes}}',
    checkout_reason_promotion_duration_four_weeks: '{count} × 4 setmanes',
    checkout_reason_promotion_duration_month: '{count, plural, one {# mes} other {# mesos}}',
    checkout_reason_promotion_duration_year: '{count, plural, one {# any} other {# anys}}',
    checkout_reason_type_manual_adjustment: 'Ajust manual',
    checkout_reason_manual_waive: 'Exempció',
    checkout_reason_manual_percent: '{percent}% de descompte',
    checkout_reason_manual_fixed_discount: 'Descompte fix de {amount}',
    checkout_reason_manual_fixed_price: 'Preu fix {amount}',
    checkout_reason_manual_fixed_discount_plain: 'Descompte fix',
    checkout_reason_manual_fixed_price_plain: 'Preu fix',
    checkout_reason_type_initial_payment: 'Pagament inicial',
    checkout_reason_initial_payment_waived: 'exempt',
    checkout_reason_detail_waive: 'exempció',
    checkout_future_scheduled: 'Comença el {date}: aleshores es cobraran {amount}',
    checkout_future_prepaid: 'Comença el {date}: es cobren {amount} ara',
    checkout_future_waived: "Comença el {date}: s'eximeixen els {amount} d'aquella data",
    checkout_split_prorated: 'Període prorratejat {start} – {end}: {days} de {period} dies · {amount}',
    checkout_line_proration_label: 'Prorrateig',
    checkout_line_proration_detail: '{days} de {period} dies',
    checkout_line_allowance: '{quantity, plural, one {# sessió} other {# sessions}} = {perRenewal} per {frequency} en aquest període de facturació {period}',
    checkout_allowance_frequency_week: 'setmana',
    checkout_allowance_frequency_four_weeks: '4 setmanes',
    checkout_allowance_frequency_month: 'mes',
    checkout_allowance_frequency_year: 'any',
    checkout_allowance_period_week: 'setmanal',
    checkout_allowance_period_four_weeks: 'de 4 setmanes',
    checkout_allowance_period_month: 'mensual',
    checkout_allowance_period_year: 'anual',
    checkout_split_prepaid: 'Períodes complets prepagats ({periods}) {start} – {end}, a part del període prorratejat · {amount}',
    checkout_reason_detail_fixed_price: 'preu fix',
    checkout_reason_detail_fixed_discount: 'descompte fix',
    prepaid_month: 'Prepagament de {count, plural, one {# mes} other {# mesos}}',
    prepaid_week: 'Prepagament de {count, plural, one {# setmana} other {# setmanes}}',
    prepaid_year: 'Prepagament de {count, plural, one {# any} other {# anys}}',
    prepaid_four_weeks: 'Prepagament de {count} × 4 setmanes',
    breakdown_plan_waiver: '{count, plural, one {# període gratuït del Pla} other {# períodes gratuïts del Pla}}',
    breakdown_promotion: '{count, plural, one {# període prepagat} other {# períodes prepagats}} al preu de la promoció ({amount})',
    breakdown_regular: '{count, plural, one {# període prepagat} other {# períodes prepagats}} al preu habitual ({amount})',
    prepaid_periods: 'Prepagament de {count, plural, one {# període} other {# períodes}}',
    line_prepaid: 'Prepagat el {date}: {amount} (esdeveniment de facturació núm. {event})',
  },
};

type Values = Record<string, string | number>;

/** The subset of ICU the messages use: `{name}` and `{name, plural, one {…} other {…}}` with `#`. */
export function formatNoteMessage(message: string, values: Values, lang: InvoiceLanguage): string {
  return message
    .replace(/\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g, (_, name, one, other) => {
      const n = Number(values[name]);
      return (new Intl.PluralRules(lang).select(n) === 'one' ? one : other).replace(/#/g, String(n));
    })
    .replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}

const PREPAID_KEYS: Record<string, string> = {
  '1_month': 'prepaid_month', '1_week': 'prepaid_week', '1_year': 'prepaid_year', '4_week': 'prepaid_four_weeks',
};
const BREAKDOWN_KEYS: Record<string, string> = {
  plan_waiver: 'breakdown_plan_waiver', promotion: 'breakdown_promotion', regular: 'breakdown_regular',
};
const ALLOWANCE_PERIODS: Record<string, string> = { '1_month': 'month', '4_week': 'four_weeks', '1_week': 'week', '1_year': 'year' };

export interface DocumentNotesInput {
  notes: LineNotes | null;
  reasons: readonly LineReason[];
  /** #4696 — on a scheduled line, what an initial payment already collected of it. */
  prepayment?: { at: Date; amount: number; eventId: number | null } | null;
  quantity: number;
  lang: InvoiceLanguage;
  settings: Pick<GymLocalization, 'time_zone' | 'date_format' | 'number_format' | 'currency'>;
}

/**
 * Every note of a line, one string each, in the Summary's order: what the charge is made of, then its
 * treatments, its proration and, last, its prepayment (#4855).
 */
export function documentLineNotes(input: DocumentNotesInput): string[] {
  const { notes: n, reasons, quantity, lang, settings } = input;
  const t = (key: string, values: Values = {}) => formatNoteMessage(LINE_NOTE_TEXT[lang][key] ?? '', values, lang);
  const day = (iso: string) => formatGymDateOnly(iso, settings);
  // The Summary's two spellings of an amount: its table's own, and the gym's for a manual adjustment.
  const money = (v: number) => `${Number(v).toFixed(2)} €`;
  const out: string[] = [];
  if (n?.fee_split?.prorated) {
    const p = n.fee_split.prorated;
    out.push(t('checkout_split_prorated',
      { start: day(p.start), end: day(p.end), days: p.days, period: p.period_days, amount: money(p.amount) }));
  }
  if (n?.fee_split?.prepaid) {
    const p = n.fee_split.prepaid;
    out.push(t('checkout_split_prepaid', { periods: p.periods, start: day(p.start), end: day(p.end), amount: money(p.amount) }));
  }
  if (n?.effective_date && n.scheduled_amount != null) {
    const key = n.prepaid ? 'checkout_future_prepaid' : n.waived ? 'checkout_future_waived' : 'checkout_future_scheduled';
    out.push(t(key, { date: day(n.effective_date), amount: money(n.scheduled_amount) }));
  }
  if (n?.prepaid_periods) {
    const c = n.prepaid_cadence;
    out.push(t((c && PREPAID_KEYS[`${c.interval}_${c.unit}`]) || 'prepaid_periods', { count: n.prepaid_periods }));
  }
  const breakdown = (n?.prepaid_breakdown ?? []).filter((g) => BREAKDOWN_KEYS[g.source] && g.periods > 0)
    .map((g) => t(BREAKDOWN_KEYS[g.source], { count: g.periods, amount: money(g.amount) }));
  if (breakdown.length > 0) out.push(breakdown.join(' + '));
  const a = n?.session_allowance;
  const period = a ? ALLOWANCE_PERIODS[`${a.cadence.interval}_${a.cadence.unit}`] : undefined;
  if (a && period) {
    out.push(t('checkout_line_allowance', {
      quantity, perRenewal: a.per_renewal,
      frequency: t(`checkout_allowance_frequency_${a.frequency}`), period: t(`checkout_allowance_period_${period}`),
    }));
  }
  for (const r of reasons) out.push(reasonText(r, t, (v) => formatGymAmount(v, settings)));
  if (n?.proration) {
    out.push(`${t('checkout_line_proration_label')}: ${t('checkout_line_proration_detail',
      { days: n.proration.days, period: n.proration.period_days })}`);
  }
  if (input.prepayment) {
    const p = input.prepayment;
    out.push(t('line_prepaid', { date: formatGymDate(p.at, settings), amount: `${p.amount.toFixed(2)} EUR`, event: p.eventId ?? '—' }));
  }
  return out;
}

type Translate = (key: string, values?: Values) => string;

/** One treatment, as `discountEntries()` words it in the Admin: its label, then its detail. */
function reasonText(r: LineReason, t: Translate, amount: (v: number) => string): string {
  if (r.code === INITIAL_PAYMENT_WAIVE_CODE) {
    return `${t('checkout_reason_type_initial_payment')}: ${t('checkout_reason_initial_payment_waived')}`;
  }
  const label = t(`checkout_reason_type_${r.type}`);
  if (r.type === 'discount' && r.name) {
    return `${label} ${t('checkout_reason_promotion', { name: r.name, benefit: promotionBenefit(r, t), duration: promotionDuration(r, t) })}`;
  }
  if (r.type === 'manual_adjustment') {
    const detail = manualDetail(r, t, amount);
    if (detail) return `${label}: ${detail}`;
  }
  if (r.action === 'waive' || r.action === 'fixed_price' || r.action === 'fixed_discount') {
    return `${label} ${t(`checkout_reason_detail_${r.action}`)}`;
  }
  return `${label} ${r.action === 'percentage_discount' && r.value != null
    ? t('checkout_discount_percent', { percent: r.value }) : t('checkout_discount_direct')}`;
}

function promotionBenefit(r: LineReason, t: Translate): string {
  const key = 'checkout_reason_promotion_benefit_';
  if (r.action === 'waive' || r.action === 'included') return t(`${key}free`);
  if (r.action === 'percentage_discount' && r.value != null) {
    return Number(r.value) >= 100 ? t(`${key}free`) : t(`${key}percent`, { percent: Number(r.value) });
  }
  return t(r.action === 'fixed_discount' || r.action === 'fixed_price' ? `${key}${r.action}` : `${key}discount`);
}

function promotionDuration(r: LineReason, t: Translate): string {
  const key = r.duration && r.duration.count > 0 ? `checkout_reason_promotion_duration_${r.duration.unit}` : null;
  return key && key in LINE_NOTE_TEXT.en ? t(key, { count: r.duration!.count }) : t('checkout_reason_promotion_duration_once');
}

function manualDetail(r: LineReason, t: Translate, amount: (v: number) => string): string | null {
  if (r.action === 'waive' || r.action === 'included') return t('checkout_reason_manual_waive');
  if (r.action === 'percentage_discount') {
    return r.value != null ? t('checkout_reason_manual_percent', { percent: Number(r.value) }) : null;
  }
  if (r.action !== 'fixed_discount' && r.action !== 'fixed_price') return null;
  return r.gross_value != null
    ? t(`checkout_reason_manual_${r.action}`, { amount: amount(Number(r.gross_value)) })
    : t(`checkout_reason_manual_${r.action}_plain`);
}
