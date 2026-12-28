// Checks that this container can authenticate against OCI (#4829).
//
// `deploy.yml` runs it inside the deployed API container:
//
//   podman exec fitness-api node ociAuthCheck.cjs
//
// It signs one `GetNamespace` request to Object Storage with the configured API
// signing key. OCI documents that call as the way to validate credentials: it
// needs no policy, so it proves who we are and nothing about what the user may
// do in Document Understanding. Nothing is stored in OCI. It prints the names of
// missing settings and OCI's status and error code, never a value.

const { createPrivateKey, sign } = require('node:crypto');
const { readFileSync } = require('node:fs');
const https = require('node:https');

const REQUIRED = [
  'OCI_TENANCY_OCID', 'OCI_USER_OCID', 'OCI_FINGERPRINT', 'OCI_REGION',
  'OCI_COMPARTMENT_OCID', 'OCI_PRIVATE_KEY_PATH',
];

function loadPrivateKey(env) {
  const key = readFileSync(env.OCI_PRIVATE_KEY_PATH);
  const passphrase = env.OCI_PRIVATE_KEY_PASSPHRASE_PATH
    ? readFileSync(env.OCI_PRIVATE_KEY_PASSPHRASE_PATH, 'utf8').replace(/\r?\n$/, '')
    : undefined;
  return createPrivateKey({ key, passphrase });
}

/** The headers of a signed, bodyless GET (OCI "Request Signatures", version 1). */
function signedGetHeaders({ env, privateKey, host, path, date }) {
  const signingString = `date: ${date}\n(request-target): get ${path}\nhost: ${host}`;
  const signature = sign('RSA-SHA256', Buffer.from(signingString), privateKey).toString('base64');
  const keyId = `${env.OCI_TENANCY_OCID}/${env.OCI_USER_OCID}/${env.OCI_FINGERPRINT}`;
  return {
    date,
    host,
    authorization: `Signature version="1",keyId="${keyId}",algorithm="rsa-sha256",headers="date (request-target) host",signature="${signature}"`,
  };
}

function get(host, path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get({ host, path, headers, timeout: 10_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
  });
}

function errorCode(body) {
  try {
    const { code } = JSON.parse(body);
    return /^\w+$/.test(code) ? code : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** `{ ok, message }`; the message is safe to log. */
async function checkOciAuth(env, request = get) {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length) return { ok: false, message: `OCI settings missing in the container: ${missing.join(', ')}` };
  if (!/^[a-z0-9-]+$/.test(env.OCI_REGION)) return { ok: false, message: 'OCI_REGION is not a region identifier' };

  let privateKey;
  try {
    privateKey = loadPrivateKey(env);
  } catch (err) {
    return { ok: false, message: `The OCI private key could not be read (${err.code || 'invalid key'})` };
  }

  const host = `objectstorage.${env.OCI_REGION}.oraclecloud.com`;
  const path = '/n/';
  try {
    const headers = signedGetHeaders({ env, privateKey, host, path, date: new Date().toUTCString() });
    const { status, body } = await request(host, path, headers);
    if (status === 200) return { ok: true, message: 'OCI authentication OK' };
    return { ok: false, message: `OCI refused the request: ${status} ${errorCode(body)}` };
  } catch (err) {
    return { ok: false, message: `OCI could not be reached (${err.code || 'request failed'})` };
  }
}

module.exports = { checkOciAuth };

if (require.main === module) {
  checkOciAuth(process.env).then(({ ok, message }) => {
    console.log(message);
    process.exitCode = ok ? 0 : 1;
  });
}
