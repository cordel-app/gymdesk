import { describe, expect, it } from 'vitest';
import { matchesSuperadminQuery, parseSuperadminQuery } from '../domain/superadminSearch';

// #3932 stage 5: Cordel → Users' Name filter.
describe('superadmin search', () => {
  const ana = { first_name: 'Ana', last_name: 'García', email: 'ana@example.com' };

  it('matches every row when there is no query', () => {
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery(undefined))).toBe(true);
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery('   '))).toBe(true);
  });

  it('matches the name or the email, ignoring case', () => {
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery('GARC'))).toBe(true);
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery('example.com'))).toBe(true);
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery('pedro'))).toBe(false);
  });

  it('requires every term, in any order', () => {
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery('garcía ana'))).toBe(true);
    expect(matchesSuperadminQuery(ana, parseSuperadminQuery('ana pedro'))).toBe(false);
  });

  it('copes with a user with no name', () => {
    const noName = { first_name: null, last_name: null, email: 'x@y.z' };
    expect(matchesSuperadminQuery(noName, parseSuperadminQuery('x@y'))).toBe(true);
    expect(matchesSuperadminQuery(noName, parseSuperadminQuery('ana'))).toBe(false);
  });
});
