// #1177 — `deploy.yml` is the only writer of the API's environment.
//
// Its deploy script deletes every `Environment=` line of the `fitness-api`
// quadlet and writes its own GitHub-sourced block, so a setting the API reads
// that `deploy.yml` does not forward cannot be set at all: a value written by
// hand on the VPS is gone after the next deploy, and nothing fails — the API
// falls back to a default. That is how the proxy-hop counts never took effect
// and how #1113's reminder run answered 401 on every pass.
//
// This gate derives the names from the code, so a new relay hop or a new
// internal-run secret cannot be added without being forwarded.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..', '..');
const SRC = join(__dirname, '..');
const DEPLOY = readFileSync(join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');
const FORWARDED_CLIENT = readFileSync(join(SRC, 'domain', 'forwardedClient.ts'), 'utf8');

/** The heredoc that becomes the API's env file (`cat > "$ENV_TMP" <<ENVEOF`). */
const ENV_FILE_BLOCK = (() => {
  const start = DEPLOY.indexOf('cat > "$ENV_TMP" <<ENVEOF');
  const end = DEPLOY.indexOf('ENVEOF', start + 30);
  return start === -1 || end === -1 ? '' : DEPLOY.slice(start, end);
})();

function productionSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' ? [] : productionSources(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

/** Every proxy-hop setting `forwardedClient.ts` reads. */
const HOP_SETTINGS = [...new Set([...FORWARDED_CLIENT.matchAll(/\benv\.([A-Z_]+_HOPS)\b/g)].map((m) => m[1]))].sort();

/** Every internal-run secret any production source reads. */
const INTERNAL_SECRETS = [
  ...new Set(
    productionSources(SRC).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/process\.env\.(INTERNAL_[A-Z_]*SECRET|[A-Z_]+_INTERNAL_SECRET)\b/g)].map((m) => m[1]),
    ),
  ),
].sort();

function expectForwarded(name: string, source: 'vars' | 'secrets') {
  // 1. Mapped from the GitHub environment into the step.
  expect(DEPLOY, `${name} mapped from ${source}`).toContain(`${name}: \${{ ${source}.${name} }}`);
  // 2. (Passed over SSH until #2045 — the deploy step now runs on the runner
  //    itself, so the step's env: is the only place it is declared.)
  // 3. Written into the API's env file (#1192 — never an inline
  //    `Environment=` line, whose value lands on podman's command line).
  expect(ENV_FILE_BLOCK, `${name} written into the env file`).toMatch(
    new RegExp(`^\\s*${name}=\\$\\{${name}(:-)?\\}$`, 'm'),
  );
}

describe('the settings the API reads are the settings deploy.yml writes', () => {
  it('finds the hop settings and internal secrets it is guarding', () => {
    // A rename that made either list empty would make this gate vacuous.
    expect(HOP_SETTINGS).toEqual(expect.arrayContaining([
      'TRUST_PROXY_HOPS',
      'PAYMENT_WEBHOOK_RELAY_HOPS',
      'INTERNAL_RUN_RELAY_HOPS',
    ]));
    expect(INTERNAL_SECRETS).toEqual(expect.arrayContaining([
      'INTERNAL_JOBS_SECRET',
    ]));
  });

  it('forwards every proxy-hop setting from a GitHub variable', () => {
    for (const name of HOP_SETTINGS) expectForwarded(name, 'vars');
  });

  it('forwards the global request budget from a GitHub variable', () => {
    expectForwarded('API_RATE_LIMIT_MAX', 'vars');
  });

  it('forwards the personal data retention switch and periods from GitHub variables', () => {
    for (const name of ['PERSONAL_DATA_RETENTION_ENABLED', 'PERSONAL_DATA_ERASE_AFTER_DAYS', 'PERSONAL_DATA_ANONYMIZE_AFTER_YEARS']) {
      expectForwarded(name, 'vars');
    }
  });

  it('forwards every internal-run secret from a GitHub secret', () => {
    for (const name of INTERNAL_SECRETS) expectForwarded(name, 'secrets');
  });

  it('writes the environment as one Environment= line per variable, like corfront', () => {
    expect(ENV_FILE_BLOCK).not.toBe('');
    // Every KEY=value line becomes an `Environment=` line of the unit, right
    // under [Container]; there is no EnvironmentFile= any more.
    expect(DEPLOY).toContain("s/^/Environment=/");
    expect(DEPLOY).toContain('sed -i "/^\\[Container\\]$/r $UNIT_ENV" "$CF"');
    expect(DEPLOY).not.toContain('EnvironmentFile=$ENV_FILE');
  });

  it('sends the API’s output to journald, where the log collector reads it (#1186)', () => {
    // corfront's units carry LogDriver=journald; the API's named none, so not
    // one line it wrote reached Loki. Removed and re-added every deploy.
    expect(DEPLOY).toContain("sed -i '/^LogDriver=/d' \"$CF\"");
    expect(DEPLOY).toContain('sed -i "/^\\[Container\\]$/a LogDriver=journald" "$CF"');
  });

  it('still replaces the unit’s whole environment, which is why the above matters', () => {
    // If this ever stops being true, a hand-set value would survive and the
    // gate's premise should be revisited rather than silently kept.
    expect(DEPLOY).toContain("sed -i '/^Environment=/d; /^EnvironmentFile=/d' \"$CF\"");
  });
});

describe('the API deploys from the self-hosted runner (#2045)', () => {
  it('has no SSH step and no secret interpolated into the script body', () => {
    expect(DEPLOY).not.toContain('appleboy/ssh-action');
    expect(DEPLOY).not.toMatch(/^\s*envs:/m);
    expect(DEPLOY).not.toMatch(/SSH_/);
    expect(DEPLOY).toMatch(/runs-on: \[self-hosted, corback, /);
    const script = DEPLOY.slice(DEPLOY.indexOf('        run: |\n            set -euo pipefail'));
    expect(script.length).toBeGreaterThan(0);
    expect(script, 'secrets interpolated into the script body').not.toContain('secrets.');
  });
});
