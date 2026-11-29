import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// #3571 stage 2: every Billing Event the application inserts is audited as
// created, in the inserting transaction. The gate: each `INSERT INTO
// billing_events` under api/src (tests excluded) is followed, before the next
// insert into that table, by a `recordBillingEventCreatedAudit(` call.

const ROOT = path.resolve(__dirname, '..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'test' && e.name !== 'scripts') out.push(...sources(p)); }
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('Billing Event creation audit gate (#3571)', () => {
  it('every INSERT INTO billing_events is followed by recordBillingEventCreatedAudit()', () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of sources(ROOT)) {
      const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const re = /INSERT INTO billing_events\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        seen += 1;
        const rest = text.slice(m.index + 1);
        const next = rest.search(/INSERT INTO billing_events\s*\(/);
        const window = next >= 0 ? rest.slice(0, next) : rest;
        // The call must come within the same function body: bound the search to ~2,500 characters.
        if (!window.slice(0, 2500).includes('recordBillingEventCreatedAudit(')) {
          missing.push(`${path.relative(ROOT, file)} @ ${text.slice(0, m.index).split('\n').length}`);
        }
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});
