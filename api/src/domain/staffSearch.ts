/**
 * #3831: the one search a list of Staff records is filtered by — the Staff
 * page (`GET /staff?q=`) and the Admin Impersonate dialog
 * (`GET /platform/impersonation/targets`) — so a person found on one is found
 * on the other. Matches first name, last name, email or employee number — the
 * last one only for a reader who receives it (#4781), or searching would tell.
 */
export function staffSearchSql(alias = 's', { employeeNumber = true } = {}): string {
  const columns = ['first_name', 'last_name', 'email', ...(employeeNumber ? ['employee_number'] : [])];
  return `(${columns.map((c) => `${alias}.${c} LIKE ?`).join(' OR ')})`;
}

/** The bound values `staffSearchSql()` takes, for a raw search string. */
export function staffSearchParams(q: string, { employeeNumber = true } = {}): string[] {
  return Array(employeeNumber ? 4 : 3).fill(`%${q}%`);
}
