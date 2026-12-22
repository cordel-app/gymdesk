// Says when MONEI changes the script our payment page loads (apps/payment/SCRIPT-INVENTORY.md).
//
//   node .github/scripts/check-monei-js.mjs            compare with the reviewed copy
//   node .github/scripts/check-monei-js.mjs --accept   record today's copy as reviewed
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const URL_ = 'https://js.monei.com/v3/monei.js';
const RECORD = new URL('../../apps/payment/monei-js.json', import.meta.url);

/** What is recorded of a copy: its hash and every host it names, the first thing to review. */
export function describeScript(source) {
  return {
    sha384: createHash('sha384').update(source).digest('base64'),
    bytes: Buffer.byteLength(source),
    hosts: [...new Set(source.match(/(?:https?|wss?):\/\/[a-z0-9.-]+/gi) ?? [])].map((h) => h.toLowerCase()).sort(),
  };
}

/** The report for a person, or null when the script is the reviewed one. */
export function changeReport(reviewed, current) {
  if (reviewed.sha384 === current.sha384) return null;
  const added = current.hosts.filter((h) => !reviewed.hosts.includes(h));
  const removed = reviewed.hosts.filter((h) => !current.hosts.includes(h));
  return [
    `MONEI changed ${URL_} since it was last reviewed (${reviewed.reviewed}).`,
    '',
    `- Hosts it names now and did not before: ${added.join(', ') || 'none'}`,
    `- Hosts it no longer names: ${removed.join(', ') || 'none'}`,
    `- Size: ${reviewed.bytes} → ${current.bytes} bytes`,
    `- sha384: ${reviewed.sha384} → ${current.sha384}`,
    '',
    'What to do: apps/payment/SCRIPT-INVENTORY.md, "When the check fails".',
  ].join('\n');
}

async function main() {
  const res = await fetch(URL_, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${URL_} answered ${res.status}`);
  const current = describeScript(await res.text());
  if (process.argv.includes('--accept')) {
    const record = { url: URL_, reviewed: new Date().toISOString().slice(0, 10), ...current };
    writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
    console.log('Recorded as reviewed.');
    return;
  }
  const report = changeReport(JSON.parse(readFileSync(RECORD, 'utf8')), current);
  console.log(report ?? 'monei.js is the reviewed copy.');
  if (report && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  if (report) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
