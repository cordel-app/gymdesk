// Which jobs of ci.yml a pull request needs, from the files it changes.
//
// The API's unit tests and its type check are not in the list because they always run:
// they read the frontends, the locales, the docs and the workflows, so any change can
// break them. This decides the expensive rest. A path no rule names runs everything, so
// a new folder costs minutes until somebody adds it here, and never a missed failure.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const JOBS = ['api', 'admin', 'payment'];

// First match wins.
const RULES = [
  [/^\.github\/workflows\/ci\.yml$|^\.github\/scripts\//, JOBS],
  [/^\.github\/workflows\//, []],
  [/^api\/src\/test\/[^/]+\.unit\.test\.ts$/, []],
  [/^api\//, ['api']],
  [/^apps\/admin\//, ['admin']],
  [/^shared\//, ['admin']],
  [/^apps\/payment\//, ['payment']],
  [/^apps\/(member|mobile)\//, []],
  [/^(docs|skills|infra|\.claude)\//, []],
  [/^[^/]+\.md$/, []],
];

export function jobsFor(files) {
  if (files.length === 0) return [...JOBS];
  const needed = new Set(files.flatMap((f) => RULES.find(([re]) => re.test(f))?.[1] ?? JOBS));
  return JOBS.filter((j) => needed.has(j));
}

/** Why the run must fail, or [] when it may pass. `results` is ci.yml's `needs` object. */
export function gateFailures(results) {
  const selector = results.select;
  if (selector?.result !== 'success') return [`select: ${selector?.result}`];
  if (results.unit?.result !== 'success') return [`unit: ${results.unit?.result}`];
  return JOBS.filter((job) => {
    const wanted = selector.outputs?.[job];
    const got = results[job]?.result;
    return !(got === 'success' || (wanted === 'false' && got === 'skipped'));
  }).map((job) => `${job}: ${results[job]?.result}`);
}

function main() {
  if (process.argv[2] === 'gate') {
    const failures = gateFailures(JSON.parse(process.env.NEEDS));
    console.log(failures.length ? `Not green: ${failures.join(', ')}` : 'Every job this change needs is green.');
    process.exit(failures.length ? 1 : 0);
  }
  // On a pull request HEAD is GitHub's merge commit, so its first parent is `main`.
  // --no-renames lists both ends of a move. Any other event runs everything.
  const files = process.env.GITHUB_EVENT_NAME === 'pull_request'
    ? execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' }).split('\0').filter(Boolean)
    : [];
  const jobs = jobsFor(files);
  const lines = JOBS.map((j) => `${j}=${jobs.includes(j)}`).join('\n');
  console.log(`${files.length} changed files\n${lines}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
