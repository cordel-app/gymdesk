// #4338 / #4339 stage 2 — a line's Direct Adjustment as the Admin edits and reads it.
//
// The one browser-side mirror of `api/src/domain/lineDirectAdjustment.ts`: the five choices the
// Direct Adjustment selector offers (none, Waive, % Discount, Fixed Discount, Fixed Price), which of
// them enable the Adjustment Value input, how a stored pair reads, and what a save sends. The
// Assigned Plan card (its fee and three benefit sections) and the Member Products form and table all
// read it, so the two features cannot word or validate an adjustment differently.
//
// Pure: no React, no `t()`, no request. Nothing is priced here: the Final Price, the totals and the
// simulation are the server's, re-read after a save (CLAUDE.md: no business logic in the frontend).
// The API stays the authority on the value's range (`parseDirectAdjustmentInput()`); the check here
// only keeps a malformed value from being sent.

export const DIRECT_ADJUSTMENT_ACTIONS = ['waive', 'percentage_discount', 'fixed_discount', 'fixed_price'] as const;
export type DirectAdjustmentAction = (typeof DIRECT_ADJUSTMENT_ACTIONS)[number];

/** What the API reads (and, on a per-member fee row, stores) as "no adjustment". */
export const NO_ADJUSTMENT = 'no_adjustment';

/** The selector's options in their order, `''` being "—" (no adjustment). */
export const DIRECT_ADJUSTMENT_CHOICES: readonly ('' | DirectAdjustmentAction)[] = ['', ...DIRECT_ADJUSTMENT_ACTIONS];

/** An adjustment while it is edited: the action (`''` for none) and the value as typed. */
export interface AdjustmentDraft {
  action: '' | DirectAdjustmentAction;
  value: string;
}

export const NO_ADJUSTMENT_DRAFT: AdjustmentDraft = { action: '', value: '' };

export function isDirectAdjustmentAction(v: unknown): v is DirectAdjustmentAction {
  return typeof v === 'string' && (DIRECT_ADJUSTMENT_ACTIONS as readonly string[]).includes(v);
}

/** Whether the Adjustment Value input is enabled: % Discount, Fixed Discount and Fixed Price only. */
export function adjustmentTakesValue(action: string | null | undefined): boolean {
  return action === 'percentage_discount' || action === 'fixed_discount' || action === 'fixed_price';
}

/** Whether the value is an amount (a currency figure) rather than a percentage. */
export function adjustmentValueIsAmount(action: string | null | undefined): boolean {
  return action === 'fixed_discount' || action === 'fixed_price';
}

const numText = (v: unknown): string => {
  if (v == null || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : '';
};

/** A stored pair as a draft. `action` is the API's word (`no_adjustment` or `null` for none). */
export function adjustmentDraftFrom(action: unknown, value: unknown): AdjustmentDraft {
  if (isDirectAdjustmentAction(action)) {
    return { action, value: action === 'waive' ? '' : numText(value) };
  }
  return NO_ADJUSTMENT_DRAFT;
}

/** A draft whose action changed: a value the new action does not take is dropped. */
export function withAdjustmentAction(draft: AdjustmentDraft, action: string): AdjustmentDraft {
  const next = isDirectAdjustmentAction(action) ? action : '';
  return { action: next, value: adjustmentTakesValue(next) ? draft.value : '' };
}

/**
 * Whether a draft may be sent: none and Waive always; a percentage 0..100; an amount ≥ 0. A value is
 * required for the three actions that take one.
 */
export function isValidAdjustmentDraft(draft: AdjustmentDraft): boolean {
  if (!adjustmentTakesValue(draft.action)) return true;
  if (draft.value.trim() === '') return false;
  const n = Number(draft.value);
  if (!Number.isFinite(n) || n < 0) return false;
  if (draft.action === 'percentage_discount') return n <= 100;
  return n <= 999999.99;
}

/** The request fields of a line's adjustment (`direct_adjustment_action` + `_value`). */
export function adjustmentRequestFields(draft: AdjustmentDraft): {
  direct_adjustment_action: string; direct_adjustment_value: number | null;
} {
  if (draft.action === '') return { direct_adjustment_action: NO_ADJUSTMENT, direct_adjustment_value: null };
  return {
    direct_adjustment_action: draft.action,
    direct_adjustment_value: adjustmentTakesValue(draft.action) ? Number(draft.value) : null,
  };
}

/** Whether two drafts are the same configuration (an untouched row is not sent). */
export function sameAdjustmentDraft(a: AdjustmentDraft, b: AdjustmentDraft): boolean {
  if (a.action !== b.action) return false;
  if (!adjustmentTakesValue(a.action)) return true;
  return Number(a.value) === Number(b.value) && a.value.trim() !== '' && b.value.trim() !== '';
}

/** The locale key of an option's label, in the caller's namespace (`direct_adjustment_<action>`). */
export function adjustmentOptionKey(action: string | null | undefined): string {
  return `direct_adjustment_${isDirectAdjustmentAction(action) ? action : 'none'}`;
}

/**
 * The Adjustment Value as a cell reads it: `10%`, a formatted amount, or `null` (the cell reads `—`)
 * for none and Waive. `formatMoney` is the page's gym formatter, so no currency is spelled here.
 */
export function adjustmentValueText(draft: AdjustmentDraft, formatMoney: (n: number) => string): string | null {
  if (!adjustmentTakesValue(draft.action) || draft.value.trim() === '') return null;
  const n = Number(draft.value);
  if (!Number.isFinite(n)) return null;
  return adjustmentValueIsAmount(draft.action) ? formatMoney(n) : `${n}%`;
}

// ─── The Membership Fee (#772's Personal Membership Fee Benefit, #2945's per-member fee) ─────────

/** The fee's shared benefit (`{ action, value }`, `no_benefit` for none) as a draft. */
export function feeAdjustmentDraft(benefit: { action: string; value: number | string | null } | null | undefined): AdjustmentDraft {
  if (!benefit) return NO_ADJUSTMENT_DRAFT;
  return adjustmentDraftFrom(benefit.action, benefit.value);
}

/** What `PUT …/fee-benefit` takes for the shared benefit. */
export function feeAdjustmentPayload(draft: AdjustmentDraft): { action: string; value: number | null } {
  if (draft.action === '') return { action: 'no_benefit', value: null };
  return { action: draft.action, value: adjustmentTakesValue(draft.action) ? Number(draft.value) : null };
}

/**
 * #2945 — a per-member fee row's own stored pair as a draft, or `null` when the row follows the
 * shared benefit (its stored action is NULL). `no_adjustment` is that member's explicit "none".
 */
export function feeMemberAdjustmentDraft(action: unknown, value: unknown): AdjustmentDraft | null {
  if (action === NO_ADJUSTMENT) return NO_ADJUSTMENT_DRAFT;
  if (isDirectAdjustmentAction(action)) return adjustmentDraftFrom(action, value);
  return null;
}

/**
 * #2945 — what Save sends for the fee rows of a `per_member` plan: one `member_adjustments` entry per
 * beneficiary row the staff member changed (an untouched row keeps what it stores). `null` when no row
 * names a member, so the caller sends the shared benefit instead.
 */
export function feeMemberAdjustmentsPayload(
  rows: { member_id: number | null }[], initial: AdjustmentDraft[], typed: AdjustmentDraft[],
): { member_id: number; direct_adjustment_action: string; direct_adjustment_value: number | null }[] | null {
  if (!rows.some((r) => r.member_id != null)) return null;
  const out: { member_id: number; direct_adjustment_action: string; direct_adjustment_value: number | null }[] = [];
  rows.forEach((row, i) => {
    if (row.member_id == null) return;
    const now = typed[i] ?? NO_ADJUSTMENT_DRAFT;
    if (sameAdjustmentDraft(now, initial[i] ?? NO_ADJUSTMENT_DRAFT)) return;
    out.push({ member_id: row.member_id, ...adjustmentRequestFields(now) });
  });
  return out;
}

// ─── Billing Event line reasons ───────────────────────────────────────────────────────────────────

/** The `manual_adjustment` reason codes a Direct Adjustment records on a Billing Event line. */
export const DIRECT_ADJUSTMENT_REASON_CODES = ['direct_discount', 'direct_waive', 'direct_fixed_discount', 'direct_fixed_price'] as const;

/**
 * #4435 — what the fee editor sends, decided once for its two requests: `PUT …/fee-benefit` on Save
 * and `POST …/fee-benefit/preview` while the adjustment is being typed, so the live Final Price is
 * priced from exactly the body Save would store. `invalid` when a row's value cannot be sent (no
 * request), `unchanged` when a per-member plan has no row changed (Save just closes, the stored
 * prices stand). Otherwise the body: the changed `member_adjustments` of a per-member plan, else the
 * shared benefit.
 */
export function feeBenefitRequest(
  rows: { member_id: number | null }[], initial: AdjustmentDraft[], typed: AdjustmentDraft[], shared: AdjustmentDraft,
): 'invalid' | 'unchanged' | Record<string, unknown> {
  if (typed.some((a) => !isValidAdjustmentDraft(a))) return 'invalid';
  const memberAdjustments = feeMemberAdjustmentsPayload(rows, initial, typed);
  if (memberAdjustments) return memberAdjustments.length === 0 ? 'unchanged' : { member_adjustments: memberAdjustments };
  return feeAdjustmentPayload(typed[0] ?? shared);
}
