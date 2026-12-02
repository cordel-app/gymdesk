/**
 * #3743: `online_product` and `mandatory_online` on `products`.
 *
 * `online_product` marks a Product that applies only to contracted online
 * services; `mandatory_online` is the online counterpart of `mandatory`
 * (#832). Both NOT NULL DEFAULT 0, so every existing Product keeps its current
 * behaviour and nothing is backfilled. No CHECK, matching `mandatory`,
 * `one_time_purchase` and `one_per_member` (ADD CONSTRAINT rebuilds the table
 * under ALGORITHM=COPY): the rules between the three flags are
 * `domain/productOnlineFlags.ts`', enforced by `POST`/`PUT /products`.
 */
const COLUMNS = ['online_product', 'mandatory_online'];

exports.up = async (knex) => {
  for (const column of COLUMNS) {
    if (!(await knex.schema.hasColumn('products', column))) {
      await knex.schema.alterTable('products', (t) => {
        t.boolean(column).notNullable().defaultTo(false);
      });
    }
  }
};

exports.down = async (knex) => {
  for (const column of [...COLUMNS].reverse()) {
    if (await knex.schema.hasColumn('products', column)) {
      await knex.schema.alterTable('products', (t) => { t.dropColumn(column); });
    }
  }
};
