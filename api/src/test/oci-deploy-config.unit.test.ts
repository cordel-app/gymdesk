// #4829 — the OCI Document Understanding credentials reach the dev API, and
// only the dev API, without the private key ever being in the unit, the env
// file, a command line or the log.
//
// The deploy script itself is run, with `podman`, `systemctl` and the other
// host commands replaced by recorders, because the promises are about what is
// left on the host after it.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkOciAuth } from '../../ociAuthCheck.cjs';

const DEPLOY = readFileSync(join(__dirname, '..', '..', '..', '.github', 'workflows', 'deploy.yml'), 'utf8');
const SCRIPT = DEPLOY.slice(DEPLOY.indexOf('            set -euo pipefail'))
  .replace(/^ {12}/gm, '')
  .replaceAll('${{ env.IMAGE_NAME }}', 'org/fitness-api')
  .replaceAll('${{ env.IMAGE_TAG }}', 'latest')
  .replaceAll("${{ inputs.environment || 'dev' }}", 'test');

const PLAIN = {
  OCI_TENANCY_OCID: 'ocid1.tenancy.test',
  OCI_USER_OCID: 'ocid1.user.test',
  OCI_FINGERPRINT: 'aa:bb:cc',
  OCI_REGION: 'eu-frankfurt-1',
  OCI_COMPARTMENT_OCID: 'ocid1.compartment.test',
};
const PEM = '-----BEGIN PRIVATE KEY-----\nKEYBODYLINE1\nKEYBODYLINE2\n-----END PRIVATE KEY-----';
const UNIT = '[Unit]\nDescription=API\n\n[Container]\nImage=ghcr.io/org/fitness-api:latest\nSecret=other,type=mount\n';

const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'oci-deploy-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A host whose commands record their arguments; podman keeps its secrets as files. */
function createHost() {
  const home = tmp();
  const bin = join(home, 'bin');
  const unitPath = join(home, '.config/containers/systemd/fitness-api.container');
  mkdirSync(bin);
  mkdirSync(join(home, 'secrets'));
  mkdirSync(join(home, '.config/containers/systemd'), { recursive: true });
  writeFileSync(unitPath, UNIT);
  const command = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >> "$HOME/calls.log"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  command('podman', `case "$1 $2" in
    "login "*) cat >/dev/null;;
    "secret create") [ -z "\${FAIL_SECRET:-}" ] || exit 1; cat > "$HOME/secrets/$4";;
    "secret rm") rm "$HOME/secrets/$3";;
    "exec "*) exit "\${EXEC_EXIT:-0}";;
  esac`);
  command('df', 'echo Avail; echo 99999999');
  for (const name of ['systemctl', 'journalctl', 'curl', 'sleep']) command(name, '');

  const required = Object.fromEntries(
    [...DEPLOY.matchAll(/^ {10}([A-Z0-9_]+): /gm)].map((m) => [m[1], m[1].startsWith('OCI_') ? '' : 'x']),
  );
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  return {
    deploy(environment: 'dev' | 'pro', extra: Record<string, string> = {}) {
      const run = spawnSync('bash', ['-c', SCRIPT], {
        encoding: 'utf8',
        env: { ...required, ...extra, DEPLOY_ENVIRONMENT: environment, HOME: home, PATH: `${bin}:${process.env.PATH}` },
      });
      return { status: run.status, log: run.stdout + run.stderr };
    },
    unit: () => read(unitPath)!,
    envFile: () => read(join(home, '.config/fitness-api/runtime.env'))!,
    calls: () => read(join(home, 'calls.log'))!,
    secret: (name: string) => read(join(home, 'secrets', name)),
  };
}

// The script is written for the VPS (GNU sed, bash 4+).
describe.skipIf(process.platform !== 'linux')('deploy.yml hands OCI credentials to the dev API', () => {
  it('mounts the key as a podman secret and writes only its path', () => {
    const host = createHost();
    const { status, log } = host.deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM });
    expect(status, log).toBe(0);

    for (const [name, value] of Object.entries(PLAIN)) expect(host.envFile()).toContain(`\n${name}=${value}\n`);
    expect(host.envFile()).toContain('\nOCI_PRIVATE_KEY_PATH=/run/secrets/oci_private_key\n');
    expect(host.envFile()).not.toContain('PASSPHRASE');
    expect(host.secret('oci_private_key')).toBe(`${PEM}\n`);
    expect(host.unit()).toMatch(/\[Container\]\n(.*\n)*Secret=oci_private_key,type=mount,mode=0400\n/);
    expect(host.unit()).toContain('Secret=other,type=mount\n');
    expect(host.calls()).toContain('podman exec fitness-api node ociAuthCheck.cjs');
    for (const text of [host.envFile(), host.unit(), host.calls(), log]) expect(text).not.toContain('KEYBODY');
  });

  it('delivers a passphrase as a second secret, and drops it when it goes', () => {
    const host = createHost();
    const { log } = host.deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM, OCI_PRIVATE_KEY_PASSPHRASE: 'pass-phrase' });
    expect(host.secret('oci_private_key_passphrase')).toBe('pass-phrase');
    expect(host.envFile()).toContain('\nOCI_PRIVATE_KEY_PASSPHRASE_PATH=/run/secrets/oci_private_key_passphrase\n');
    expect(host.unit()).toContain('Secret=oci_private_key_passphrase,type=mount,mode=0400\n');
    for (const text of [host.envFile(), host.unit(), host.calls(), log]) expect(text).not.toContain('pass-phrase');

    // A second deploy leaves one line per secret, not two.
    expect(host.deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM }).status).toBe(0);
    expect(host.unit().match(/^Secret=oci_/gm)).toHaveLength(1);
    expect(host.secret('oci_private_key_passphrase')).toBeNull();
  });

  it('deploys without OCI when a value is missing, and names it', () => {
    const host = createHost();
    host.deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM });
    const { status, log } = host.deploy('dev', { ...PLAIN, OCI_REGION: '', OCI_PRIVATE_KEY: PEM });
    expect(status, log).toBe(0);
    expect(log).toMatch(/::warning title=OCI not configured::.*: OCI_REGION\./);
    expect(host.unit()).not.toContain('Secret=oci_');
    expect(host.envFile()).not.toContain('OCI_');
    expect(host.secret('oci_private_key')).toBeNull();
  });

  it('never leaves the unit naming a secret that could not be created', () => {
    const host = createHost();
    host.deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM });
    expect(host.deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM, FAIL_SECRET: '1' }).status).not.toBe(0);
    expect(host.unit()).not.toContain('Secret=oci_');
  });

  it('keeps the deploy when OCI refuses the credentials', () => {
    const { status, log } = createHost().deploy('dev', { ...PLAIN, OCI_PRIVATE_KEY: PEM, EXEC_EXIT: '1' });
    expect(status, log).toBe(0);
    expect(log).toContain('::warning title=OCI authentication failed::');
  });

  it('changes nothing on pro', () => {
    const host = createHost();
    const { status, log } = host.deploy('pro', { ...PLAIN, OCI_PRIVATE_KEY: PEM });
    expect(status, log).toBe(0);
    expect(log).not.toContain('OCI');
    expect(host.unit()).not.toContain('oci_');
    expect(host.envFile()).not.toContain('OCI_');
    expect(host.calls()).not.toContain('podman secret');
    // Nor does GitHub hand a pro run the values.
    const mapped = [...DEPLOY.matchAll(/^ {10}(OCI_\w+): (.*)$/gm)];
    expect(mapped).toHaveLength(7);
    for (const [, name, value] of mapped) {
      const source = name.startsWith('OCI_PRIVATE_KEY') ? 'secrets' : 'vars';
      expect(value).toBe(`\${{ (inputs.environment || 'dev') == 'dev' && ${source}.${name} || '' }}`);
    }
  });
});

describe('ociAuthCheck', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

  function env(passphrase?: string) {
    const dir = tmp();
    const key = join(dir, 'key.pem');
    writeFileSync(key, privateKey.export({
      type: 'pkcs8', format: 'pem', ...(passphrase ? { cipher: 'aes-256-cbc', passphrase } : {}),
    }));
    const settings: Record<string, string> = { ...PLAIN, OCI_PRIVATE_KEY_PATH: key };
    if (passphrase) {
      settings.OCI_PRIVATE_KEY_PASSPHRASE_PATH = join(dir, 'passphrase');
      writeFileSync(settings.OCI_PRIVATE_KEY_PASSPHRASE_PATH, passphrase);
    }
    return settings;
  }

  it.each([undefined, 'pass-phrase'])('signs a request OCI can verify (passphrase: %s)', async (passphrase) => {
    const result = await checkOciAuth(env(passphrase), async (host: string, path: string, headers: Record<string, string>) => {
      expect(host).toBe('objectstorage.eu-frankfurt-1.oraclecloud.com');
      const field = (name: string) => headers.authorization.match(new RegExp(`${name}="([^"]*)"`))![1];
      expect(field('keyId')).toBe('ocid1.tenancy.test/ocid1.user.test/aa:bb:cc');
      // Rebuilt from the headers the signature declares, as OCI does.
      const signed = field('headers').split(' ')
        .map((h) => `${h}: ${h === '(request-target)' ? `get ${path}` : headers[h]}`).join('\n');
      expect(verify('RSA-SHA256', Buffer.from(signed), createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })), Buffer.from(field('signature'), 'base64'))).toBe(true);
      return { status: 200, body: '"namespace"' };
    });
    expect(result).toEqual({ ok: true, message: 'OCI authentication OK' });
  });

  it('reports a refusal by its code, without the body', async () => {
    const body = JSON.stringify({ code: 'NotAuthenticated', message: 'ocid1.user.test is unknown' });
    expect(await checkOciAuth(env(), async () => ({ status: 401, body })))
      .toEqual({ ok: false, message: 'OCI refused the request: 401 NotAuthenticated' });
  });

  it('names missing settings and exits 1 when run as the deploy runs it', () => {
    try {
      execFileSync(process.execPath, [join(__dirname, '..', '..', 'ociAuthCheck.cjs')], { env: {}, encoding: 'utf8' });
      expect.unreachable();
    } catch (err) {
      expect((err as { status: number }).status).toBe(1);
      expect((err as { stdout: string }).stdout).toContain('OCI_PRIVATE_KEY_PATH');
    }
  });
});
