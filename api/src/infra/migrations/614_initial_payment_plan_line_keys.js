/**
 * #4881 stage 4 — a stored Initial Payment choice names its plan by the plan's own snapshot.
 *
 * `initial_payment_waivers.line_key` (474) and `initial_payment_prepayments.line_key` (589) identify a
 * Membership Fee or included Product line of a cart as `fee:<label>:<member>` / `item:<label>:<product>:<member>`.
 * The label of the plan a Product Set linked first was the **set's** id, every other plan's its snapshot's
 * id. It is the snapshot's id for every plan now, so the keys written under the old label are renamed; a
 * choice left behind would apply to nothing and the member would be charged a line staff waived.
 *
 * Only carts still open read these keys (`in_cart`, `pending_payment`), so only theirs are rewritten.
 * `billing_event_lines.line_key` is history no reader resolves a plan from (`ref:` keys only): not touched.
 * `IGNORE`: a plan taken off a cart leaves its choice behind, so the new key may already be stored; the
 * leftover row then keeps the old label, which no line carries.
 * It is its own migration, apart from the DDL of 615, so a DDL that fails and is retried never runs it twice.
 *
 * Deploy with the API: the previous API reads the old label.
 */
const TABLES = ['initial_payment_waivers', 'initial_payment_prepayments'];

/** Each open set's first billable plan link, and the two labels its keys can carry. */
const FIRST_PLAN = `
  SELECT ps.id AS set_id, ps.gym_id, ps.purchase_id, j.plan_snapshot_id AS snapshot_id
    FROM product_sets ps
    JOIN (SELECT product_set_id, MIN(id) AS id FROM product_set_plan_snapshots
           WHERE entitlement_only = 0 GROUP BY product_set_id) f ON f.product_set_id = ps.id
    JOIN product_set_plan_snapshots j ON j.id = f.id
   WHERE ps.status IN ('in_cart', 'pending_payment') AND ps.purchase_id IS NOT NULL`;

async function relabel(knex, from, to) {
  for (const table of TABLES) {
    for (const kind of ['fee', 'item']) {
      await knex.raw(`
        UPDATE IGNORE ${table} w
          JOIN (${FIRST_PLAN}) p ON p.purchase_id = w.purchase_id AND p.gym_id = w.gym_id
           SET w.line_key = CONCAT('${kind}:', p.${to}, SUBSTRING(w.line_key, CHAR_LENGTH(CONCAT('${kind}:', p.${from})) + 1))
         WHERE p.${from} <> p.${to}
           AND w.line_key LIKE CONCAT('${kind}:', p.${from}, ':%')`);
    }
  }
}

exports.up = (knex) => relabel(knex, 'set_id', 'snapshot_id');
exports.down = (knex) => relabel(knex, 'snapshot_id', 'set_id');
