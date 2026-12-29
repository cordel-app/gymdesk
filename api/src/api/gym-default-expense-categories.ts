import { db } from '../infra/db';
import { DEFAULT_EXPENSE_CATEGORIES } from '../domain/expenseCategories';

/** #4833 — gives a new gym the initial expense categories. A name it already has is left alone. */
export async function seedExpenseCategories(gymId: string, actor: string | null): Promise<void> {
  await db.query(
    `INSERT IGNORE INTO expense_categories (gym_id, name, created_by)
     VALUES ${DEFAULT_EXPENSE_CATEGORIES.map(() => '(?, ?, ?)').join(', ')}`,
    DEFAULT_EXPENSE_CATEGORIES.flatMap((name) => [gymId, name, actor]),
  );
}
