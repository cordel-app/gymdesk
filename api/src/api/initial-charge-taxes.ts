// #2947 — the SQL half of `domain/initialChargeTaxes.ts`: the rates a ProductSet's
// initial charge lines are taxed at, read from the plans and Products the set carries.
import { db, Tx } from '../infra/db';
import type { InitialChargeTaxRates } from '../domain/initialChargeTaxes';

type Exec = Pick<Tx, 'query'> | typeof db;

const rateOf = (v: unknown): number | null => (v == null ? null : Number(v));

export async function loadInitialChargeTaxRates(
  exec: Exec, gymId: string, productSetId: number, productIds: number[],
): Promise<InitialChargeTaxRates> {
  const { rows: sys } = await exec.query<any>(
    `SELECT rate_percent FROM tax_rates
      WHERE gym_id = ? AND is_system = 1 AND deleted_at IS NULL
      ORDER BY id LIMIT 1`, [gymId]);
  const system = rateOf(sys[0]?.rate_percent);

  // A Membership Fee line is keyed as `loadProductSetSimulationAssignments()` keys its
  // assignment: by its plan snapshot's id, every plan of the set alike (#4881 stage 4).
  const { rows: plans } = await exec.query<any>(
    `SELECT s.id, tr.rate_percent
       FROM product_set_plan_snapshots psj
       JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
       LEFT JOIN membership_plans mp ON mp.id = s.membership_plan_id
       LEFT JOIN tax_rates tr ON tr.id = mp.tax_rate_id AND tr.gym_id = s.gym_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0`, [gymId, productSetId]);
  const byFeeKey = new Map<number, number | null>(plans.map((p: any) => [Number(p.id), rateOf(p.rate_percent)]));

  const byProduct = new Map<number, number | null>();
  const ids = [...new Set(productIds)];
  if (ids.length > 0) {
    const { rows } = await exec.query<any>(
      `SELECT p.id, tr.rate_percent
         FROM products p LEFT JOIN tax_rates tr ON tr.id = p.tax_rate_id AND tr.gym_id = p.gym_id
        WHERE p.gym_id = ? AND p.id IN (${ids.map(() => '?').join(',')})`, [gymId, ...ids]);
    for (const r of rows) byProduct.set(Number(r.id), rateOf(r.rate_percent));
  }
  return { system, byFeeKey, byProduct };
}
