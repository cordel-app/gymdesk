// #2567 stage 1 — the PRIVATE Cloudflare R2 client, used exclusively for
// invoices and receipts, and since #2647 stage 3 for the encrypted material of
// compliance credentials and since #4833 stage 3 for the documents of a gym's
// expenses. It shares nothing with `storage.ts` (the public
// bucket for images): its own credentials, bucket and endpoint, and no public
// URL — a document leaves this module only as bytes, through an authenticated
// API route.
import { createHash } from 'node:crypto';
import {
  S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { isComplianceCredentialKey, parseBillingObjectKey } from '../domain/billingDocumentKeys';
import { isExpenseDocumentKey } from '../domain/expenseDocuments';

function getConfig() {
  return {
    endpoint: process.env.CLOUDFLARE_R2_PRIVATE_ENDPOINT,
    accessKeyId: process.env.CLOUDFLARE_R2_PRIVATE_ACCESS_KEY_ID,
    secretAccessKey: process.env.CLOUDFLARE_R2_PRIVATE_SECRET_ACCESS_KEY,
    bucket: process.env.CLOUDFLARE_R2_PRIVATE_BUCKET,
  };
}

export function getMissingPrivateStorageConfigKeys(): string[] {
  const c = getConfig();
  const missing: string[] = [];
  if (!c.endpoint) missing.push('CLOUDFLARE_R2_PRIVATE_ENDPOINT');
  if (!c.accessKeyId) missing.push('CLOUDFLARE_R2_PRIVATE_ACCESS_KEY_ID');
  if (!c.secretAccessKey) missing.push('CLOUDFLARE_R2_PRIVATE_SECRET_ACCESS_KEY');
  if (!c.bucket) missing.push('CLOUDFLARE_R2_PRIVATE_BUCKET');
  return missing;
}

export function isPrivateStorageConfigured(): boolean {
  return getMissingPrivateStorageConfigKeys().length === 0;
}

let cachedClient: S3Client | null = null;

function getClient(): S3Client {
  if (cachedClient) return cachedClient;
  const { endpoint, accessKeyId, secretAccessKey } = getConfig();
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error('Private Cloudflare R2 storage is not configured for this deployment');
  }
  cachedClient = new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    // Same pin as the public client (#542): R2 rejects aws-chunked checksums.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return cachedClient;
}

function requireBucket(): string {
  const { bucket } = getConfig();
  if (!bucket) throw new Error('Private Cloudflare R2 storage is not configured for this deployment');
  return bucket;
}

/** True when an object already exists at `key` (a document is never overwritten). */
export async function privateObjectExists(key: string): Promise<boolean> {
  try {
    await getClient().send(new HeadObjectCommand({ Bucket: requireBucket(), Key: key }));
    return true;
  } catch (err: any) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') return false;
    throw err;
  }
}

/**
 * Writes a document at an exact key and refuses to replace an existing one: an
 * issued document is never overwritten. Returns the key (there is no URL).
 */
export async function putPrivateDocument(key: string, body: Buffer, contentType = 'application/pdf'): Promise<string> {
  if (await privateObjectExists(key)) {
    throw new Error(`A document already exists at ${key}`);
  }
  await getClient().send(new PutObjectCommand({
    Bucket: requireBucket(), Key: key, Body: body, ContentType: contentType,
  }));
  return key;
}

export async function getPrivateDocument(key: string): Promise<{ body: Buffer; contentType: string | null }> {
  const result = await getClient().send(new GetObjectCommand({ Bucket: requireBucket(), Key: key }));
  const bytes = await (result.Body as any)?.transformToByteArray();
  if (!bytes) throw new Error('Object has no body');
  return { body: Buffer.from(bytes), contentType: result.ContentType ?? null };
}

/** Whether two stored documents are the same bytes. */
export function sameDocument(a: Buffer, b: Buffer): boolean {
  const digest = (x: Buffer) => createHash('sha256').update(x).digest('hex');
  return a.length === b.length && digest(a) === digest(b);
}

/** Every object key under `prefix`. */
export async function listPrivateObjects(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await getClient().send(new ListObjectsV2Command({
      Bucket: requireBucket(), Prefix: prefix, ContinuationToken: token,
    }));
    for (const o of page.Contents ?? []) if (o.Key) keys.push(o.Key);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

/**
 * #4830: deletes the old copy of a billing PDF that was given a new key. An
 * issued document is never deleted, only a second copy of it: both keys must be
 * billing PDFs of the same gym folder, and the copy that stays is read back and
 * compared here, immediately before the delete, rather than trusted to the caller.
 */
export async function deleteSupersededPrivateDocument(oldKey: string, keptKey: string): Promise<void> {
  const from = parseBillingObjectKey(oldKey);
  const to = parseBillingObjectKey(keptKey);
  if (!from || !to || oldKey === keptKey || from.gymFolder !== to.gymFolder) {
    throw new Error('Only the old copy of a renamed billing document may be deleted');
  }
  const [oldDoc, kept] = [await getPrivateDocument(oldKey), await getPrivateDocument(keptKey)];
  if (!sameDocument(oldDoc.body, kept.body)) {
    throw new Error(`${oldKey} and ${keptKey} are different documents; nothing was deleted`);
  }
  await getClient().send(new DeleteObjectCommand({ Bucket: requireBucket(), Key: oldKey }));
}

/**
 * #2647 stage 3: deletes a compliance credential's encrypted object. An issued
 * invoice or receipt is the record and is never deleted (only the old copy of a renamed
 * one, above), so any other key is refused here rather than trusted to the caller.
 */
export async function deletePrivateCredentialObject(key: string): Promise<void> {
  if (!isComplianceCredentialKey(key)) throw new Error('Only a compliance credential object may be deleted');
  await getClient().send(new DeleteObjectCommand({ Bucket: requireBucket(), Key: key }));
}

/**
 * #4833 stage 3: removes the file of an upload whose `expense_documents` row was not written. A
 * recorded document's file is never deleted, which `dropUnrecordedExpenseFile()` checks first.
 */
export async function deleteUnrecordedExpenseDocumentObject(key: string): Promise<void> {
  if (!isExpenseDocumentKey(key)) throw new Error('Only an expense document object may be deleted');
  await getClient().send(new DeleteObjectCommand({ Bucket: requireBucket(), Key: key }));
}
