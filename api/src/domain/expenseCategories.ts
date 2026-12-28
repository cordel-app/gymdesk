/** #4833 — the categories a gym starts with. Each gym then renames, adds or retires its own. Mirrors migration 602. */
export const DEFAULT_EXPENSE_CATEGORIES: readonly string[] = [
  'Rent & Lease', 'Utilities', 'Equipment', 'Maintenance & Repairs', 'Cleaning',
  'Software & Subscriptions', 'Marketing & Advertising', 'Insurance', 'Professional Services',
  'Office Supplies', 'Taxes & Fees', 'Travel & Transport', 'Financial Expenses', 'Bank Fees',
  'Merchandise', 'Other',
];

export const EXPENSE_CATEGORY_STATUSES = ['active', 'inactive'] as const;
