/**
 * #3646: a paid one-time Sessions Product is a Professional Service grant of its own.
 *
 * Buying a Sessions package as a one-time purchase (the Admin's Add Product, the cart, the Members
 * App) froze it in `product_session_snapshots`, but the derived wallet
 * (`loadMemberProfessionalServiceGrants()`) had no leg reading that table, so a paid package
 * credited nothing. The wallet now reads it as the grant kind `product_purchase` (reference = the
 * purchase id, `source_id`), and a session spent from it is a `professional_service_consumptions`
 * row of that kind, so `chk_psc_kind` (current definition: migration 242) gains the value. Nothing
 * is stored for the grant itself and nothing is backfilled: the balance is derived on read, so every
 * purchase already paid is credited by the read, once, with no writer to repeat.
 *
 * `professional_service_reservations.source_kind` carries no CHECK. `down` refuses while a row of
 * the new kind exists, as 242 does for its own.
 */

const KINDS_UP = ['plan_session', 'promotion_session', 'membership_service', 'class_package', 'manual_adjustment', 'product_purchase'];
const KINDS_DOWN = KINDS_UP.slice(0, 5);

async function hasCheck(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'professional_service_consumptions'
        AND CONSTRAINT_NAME = 'chk_psc_kind' AND CONSTRAINT_TYPE = 'CHECK'`,
  );
  return rows.length > 0;
}

// One ALTER when the CHECK exists, so the column is never left unguarded between the two.
async function setCheck(knex, kinds) {
  const add = `ADD CONSTRAINT chk_psc_kind CHECK (source_kind IN (${kinds.map((k) => `'${k}'`).join(', ')}))`;
  await knex.raw((await hasCheck(knex))
    ? `ALTER TABLE professional_service_consumptions DROP CHECK chk_psc_kind, ${add}`
    : `ALTER TABLE professional_service_consumptions ${add}`);
}

exports.up = async (knex) => {
  await setCheck(knex, KINDS_UP);
};

exports.down = async (knex) => {
  const [rows] = await knex.raw(
    "SELECT COUNT(*) AS n FROM professional_service_consumptions WHERE source_kind = 'product_purchase'");
  if (Number(rows[0].n) > 0) {
    throw new Error('Cannot roll back 508: product_purchase rows exist in professional_service_consumptions');
  }
  await setCheck(knex, KINDS_DOWN);
};

exports.KINDS = KINDS_UP;
