// #2125 M6b-42 — a reader that needs the value of a Product Set's link to its assignment (the legacy
// `user_memberships` id) reads it off the set's anchor with `productSetLegacyAssignmentIdSql()`, never
// `product_sets.user_membership_id`, the column the re-key drops. The readers left are pinned: the
// snapshot sync (which is what names a Draft's snapshot from the set's link, before an anchor exists),
// the projection (a writer of the link, moved with the writers), the drift report (which compares the
// two columns) and the beneficiaries fallback. The list may only shrink: since M6b-43 the projection
// and the beneficiaries fallback read the anchor too, leaving the snapshot sync and the drift report.
// Since M6b-44 the snapshot sync reads the anchor as well (the link writers name the snapshot when they
// link a set, `nameAssignmentSnapshot()`), leaving the drift report, which compares the two columns.
// Since M6b-45 the gate also catches a statement that names the column bare (`SELECT user_membership_id
// FROM product_sets`) or reads it through `ps.*`, so no statement but the drift report and the writers'
// `SET user_membership_id = …` reads it before the column is dropped. Since M6b-46 (migration 441) the
// column is gone: nothing reads it, and the last test fails the build if a writer names it again.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { productSetLegacyAssignmentIdSql, productSetPrimaryAssignmentSql } from '../domain/planAssignments';

const API_SRC = join(__dirname, '..');

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'test' || entry === 'migrations') continue;
      sourceFiles(full, found);
    } else if (entry.endsWith('.ts')) {
      found.push(full);
    }
  }
  return found;
}

const READ = /\b(?:ps|prev)\.user_membership_id\b/g;

const ALLOWED: Record<string, number> = {};

function readsOf(file: string): number {
  return readFileSync(file, 'utf8').split('\n')
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .reduce((n, line) => n + (line.match(READ)?.length ?? 0), 0);
}

describe('a Product Set link value is read through its anchor (#2125 M6b-42)', () => {
  it('only the pinned files read product_sets.user_membership_id', () => {
    const found: Record<string, number> = {};
    for (const f of sourceFiles(API_SRC)) {
      const n = readsOf(f);
      if (n > 0) found[f.slice(API_SRC.length + 1).replace(/\\/g, '/')] = n;
    }
    expect(found).toEqual(ALLOWED);
  });

  it('no statement reads product_sets.user_membership_id bare (#2125 M6b-45)', () => {
    const found: string[] = [];
    for (const f of sourceFiles(API_SRC)) {
      const rel = f.slice(API_SRC.length + 1).replace(/\\/g, '/');
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/`[^`]*`|'[^'\n]*'/g)) {
        const stmt = m[0];
        if (!/\bFROM\s+product_sets\b/.test(stmt) || !/^[`']\s*SELECT\b/.test(stmt)) continue;
        // A bare column in the select list or the WHERE clause; an alias (`AS user_membership_id`), a
        // qualified column of another table and the `anchor_plan_snapshot_id` of a snapshot are fine.
        const bare = stmt.replace(/\bAS\s+user_membership_id\b/g, '').match(/(?<![.\w])user_membership_id\b/);
        if (bare) found.push(`${rel}: ${stmt.slice(0, 80)}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('no statement writes product_sets.user_membership_id (#2125 M6b-46, migration 441)', () => {
    const found: string[] = [];
    for (const f of sourceFiles(API_SRC)) {
      const rel = f.slice(API_SRC.length + 1).replace(/\\/g, '/');
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/`[^`]*`|'[^'\n]*'/g)) {
        const stmt = m[0];
        const write = /\bUPDATE\s+product_sets\b[^`']*?\bSET\b[^`']*?(?<![.\w])user_membership_id\s*=/.test(stmt)
          || /\bINSERT\s+INTO\s+product_sets\s*\([^)]*(?<![.\w])user_membership_id\b/.test(stmt);
        if (write) found.push(`${rel}: ${stmt.slice(0, 80)}`);
      }
    }
    expect(found).toEqual([]);
  });

  // #4471 stage 11 — the production readers of one assignment per Product Set (the set's first plan's) are
  // pinned, and the list may only shrink: the snapshot sync, *My Plans*, the beneficiaries of an
  // assignment and the bridge's first-plan check read each plan's own snapshot since this stage, and
  // the Promotion's edited assignment and the projection's predecessor since stage 12. The later
  // stages of #4471 retire the rest and then both helpers.
  it('only the pinned files read one assignment per Product Set (#4471 stage 11)', () => {
    const PINNED = [
      'api/assignment-config.ts',
      'api/member-membership-configuration.ts',
      'domain/planAssignments.ts',
    ];
    const found = sourceFiles(API_SRC)
      .filter((f) => readFileSync(f, 'utf8').split('\n')
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .some((line) => /\bproductSet(?:Primary|Legacy)Assignment(?:Id)?Sql\(/.test(line)))
      .map((f) => f.slice(API_SRC.length + 1).replace(/\\/g, '/'))
      .sort();
    expect(found).toEqual(PINNED);
  });

  it('the helper reads the anchor snapshot\'s legacy id', () => {
    const sql = productSetLegacyAssignmentIdSql('p');
    expect(sql).toBe(productSetPrimaryAssignmentSql('p'));
    expect(sql).toContain('psa_s.anchor_plan_snapshot_id');
    expect(sql).not.toContain('p.user_membership_id');
  });
});
