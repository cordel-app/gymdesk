/**
 * #4853 — the notes a receipt or invoice prints beneath each line of an Initial Payment or cart
 * checkout, by line id and in the document's language. The I/O half of `domain/lineNotes.ts`: the
 * facts stored on the line and its persisted reasons. A scheduled obligation's lines are not read here.
 */
import type { Tx } from '../infra/db';
import { invoiceLanguage } from '../domain/billingInvoice';
import { lineReasonsView } from '../domain/checkoutSummary';
import { DEFAULT_GYM_LOCALIZATION } from '../domain/gymLocalization';
import { documentLineNotes, storedLineNotes } from '../domain/lineNotes';

export async function loadDocumentLineNotes(
  exec: Tx, gymId: string, eventId: number, locale: string,
): Promise<Map<number, string[]>> {
  const { rows: lines } = await exec.query<any>(
    `SELECT bel.id, bel.quantity, bel.notes, g.date_format, g.number_format, g.currency
       FROM billing_event_lines bel
       JOIN billing_events be ON be.id = bel.billing_event_id AND be.gym_id = bel.gym_id
       JOIN gyms g ON g.id = bel.gym_id
      WHERE bel.billing_event_id = ? AND bel.gym_id = ? AND be.event_type IN ('payment_recorded', 'product_purchase')
      ORDER BY bel.id`, [eventId, gymId]);
  const out = new Map<number, string[]>();
  if (lines.length === 0) return out;
  const { rows: reasons } = await exec.query<any>(
    `SELECT r.billing_event_line_id, r.reason_type, r.source, r.reason_code, r.action, r.value, r.gross_value, r.name,
            r.duration_count, r.duration_unit
       FROM billing_event_line_reasons r
       JOIN billing_event_lines bel ON bel.id = r.billing_event_line_id AND bel.gym_id = r.gym_id
      WHERE bel.billing_event_id = ? AND r.gym_id = ?
      ORDER BY r.billing_event_line_id, r.position`, [eventId, gymId]);
  for (const l of lines) {
    const notes = documentLineNotes({
      notes: storedLineNotes(l.notes),
      reasons: lineReasonsView(reasons.filter((r: any) => Number(r.billing_event_line_id) === Number(l.id))),
      quantity: Number(l.quantity),
      lang: invoiceLanguage(locale),
      settings: {
        date_format: l.date_format ?? DEFAULT_GYM_LOCALIZATION.date_format,
        number_format: l.number_format ?? DEFAULT_GYM_LOCALIZATION.number_format,
        currency: l.currency ?? DEFAULT_GYM_LOCALIZATION.currency,
      },
    });
    if (notes.length > 0) out.set(Number(l.id), notes);
  }
  return out;
}
