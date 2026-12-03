/**
 * #3831: the one search a list of Staff records is filtered by — the Staff
 * page (`GET /staff?q=`) and the Admin Impersonate dialog
 * (`GET /platform/impersonation/targets`) — so a person found on one is found
 * on the other. Matches first name, last name, email or employee number.
 */
export function staffSearchSql(alias = 's'): string {
  return `(${alias}.first_name LIKE ? OR ${alias}.last_name LIKE ? OR ${alias}.email LIKE ? OR ${alias}.employee_number LIKE ?)`;
}

/** The bound values `staffSearchSql()` takes, for a raw search string. */
export function staffSearchParams(q: string): string[] {
  const like = `%${q}%`;
  return [like, like, like, like];
}
