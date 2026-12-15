import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { decrypt as decryptLegacyGlobal, getMasterKeys, type MasterKeys } from './crypto.ts';
import { db } from './db/client.ts';
import { organisations } from './db/schema.ts';

// Per-organisation envelope encryption at rest.
//
// Each organisation has a unique 32-byte random salt (`encryption_salt`) and a
// random 256-bit Data Encryption Key (DEK) stored wrapped in `encrypted_dek`.
// The Key Encryption Key (KEK) is derived via HKDF-SHA256 from the instance
// master key (ENCRYPTION_KEY, falling back to AUTH_SECRET) using the
// organisation's salt and ID.
//
// Field values are encrypted with AES-256-GCM using the org DEK, a fresh
// 12-byte IV, and AAD bound to `(organizationId, field)` so ciphertexts cannot
// be swapped across tenants or across columns.

export const ORG_CIPHERTEXT_PREFIX = 'enc:v1:';

/** Exact base64url envelope: 12-byte IV (16 chars) . 16-byte tag (22 chars) . ciphertext. */
const ENVELOPE_PATTERN = /^enc:v1:[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]*$/;

const SALT_BYTES = 32;
const DEK_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

const MAX_CACHE_ENTRIES = 500;
const CACHE_TTL_MS = 10 * 60_000;

export type EncryptedJsonEnvelope = {
  __enc: 'v1';
  data: string;
};

/** Whether a text column value is already encrypted with the org-crypto v1 envelope. */
export const isEncryptedValue = (value: string): boolean => ENVELOPE_PATTERN.test(value);

/** Whether a JSONB column value is already wrapped in an encrypted v1 envelope. */
export function isEncryptedJson(value: unknown): value is EncryptedJsonEnvelope {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    '__enc' in value &&
    (value as Record<string, unknown>).__enc === 'v1' &&
    typeof (value as Record<string, unknown>).data === 'string' &&
    isEncryptedValue((value as Record<string, unknown>).data as string)
  );
}

/** Derives a 256-bit Key Encryption Key (KEK) for one organisation from a master key and its salt. */
export function deriveOrgKek(masterKey: string, organizationId: string, salt: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      masterKey,
      Buffer.from(salt, 'base64url'),
      `openscrum:org-kek:v1:${organizationId}`,
      32,
    ),
  );
}

function encryptRaw(key: Buffer, plain: Buffer, aad: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return `${ORG_CIPHERTEXT_PREFIX}${[iv, cipher.getAuthTag(), data]
    .map((part) => part.toString('base64url'))
    .join('.')}`;
}

function decryptRaw(key: Buffer, stored: string, aad: string): Buffer {
  if (!stored.startsWith(ORG_CIPHERTEXT_PREFIX)) {
    throw new Error('Malformed encrypted value');
  }
  const parts = stored.slice(ORG_CIPHERTEXT_PREFIX.length).split('.');
  if (parts.length !== 3) throw new Error('Malformed encrypted value');
  const [iv, tag, data] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !data || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Malformed encrypted value');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

const dekAad = (organizationId: string) => `openscrum:org-dek:v1:${organizationId}`;
const fieldAad = (organizationId: string, field: string) =>
  `openscrum:field:v1:${organizationId}:${field}`;

/** Generates a fresh random per-organisation salt and 256-bit DEK, wrapped under the master key. */
export function generateOrgKeyMaterial(
  organizationId: string,
  masterKey = getMasterKeys().primary,
): { salt: string; dek: Buffer; encryptedDek: string } {
  const salt = randomBytes(SALT_BYTES).toString('base64url');
  const dek = randomBytes(DEK_BYTES);
  const kek = deriveOrgKek(masterKey, organizationId, salt);
  const encryptedDek = encryptRaw(kek, dek, dekAad(organizationId));
  return { salt, dek, encryptedDek };
}

/** Wraps an existing 32-byte org DEK under a master key and organisation salt. */
export function wrapOrgDek(
  dek: Buffer,
  organizationId: string,
  salt: string,
  masterKey = getMasterKeys().primary,
): string {
  const kek = deriveOrgKek(masterKey, organizationId, salt);
  return encryptRaw(kek, dek, dekAad(organizationId));
}

/**
 * Unwraps an organisation's DEK using the primary master key, falling back to
 * previous master keys during a master-key rotation.
 */
export function unwrapOrgDek(
  encryptedDek: string,
  organizationId: string,
  salt: string,
  masterKeys: MasterKeys = getMasterKeys(),
): { dek: Buffer; usedFallback: boolean } {
  const tryKey = (masterKey: string) => {
    const kek = deriveOrgKek(masterKey, organizationId, salt);
    const dek = decryptRaw(kek, encryptedDek, dekAad(organizationId));
    if (dek.length !== DEK_BYTES) throw new Error('Invalid organisation DEK length');
    return dek;
  };
  try {
    return { dek: tryKey(masterKeys.primary), usedFallback: false };
  } catch (primaryError) {
    for (const fallback of masterKeys.fallbacks) {
      try {
        return { dek: tryKey(fallback), usedFallback: true };
      } catch {
        // Try the next fallback key.
      }
    }
    throw primaryError;
  }
}

export type OrgCrypto = {
  readonly organizationId: string;
  /** Encrypts a non-null string bound to `field` (e.g. `'planning_stories.title'`). */
  encrypt: (field: string, plain: string) => string;
  /** Decrypts an `enc:v1:` string, or returns legacy plaintext unchanged. Throws on tampered ciphertext. */
  decrypt: (field: string, stored: string) => string;
  encryptNullable: (field: string, plain: string | null | undefined) => string | null;
  decryptNullable: (field: string, stored: string | null | undefined) => string | null;
  encryptArray: (field: string, values: readonly string[]) => string[];
  decryptArray: (field: string, values: readonly string[]) => string[];
  encryptNullableArray: (field: string, values: readonly string[] | null | undefined) => string[] | null;
  decryptNullableArray: (field: string, values: readonly string[] | null | undefined) => string[] | null;
  /** Encrypts a JSON-serialisable value into an encrypted JSONB envelope. */
  encryptJson: <T>(field: string, value: T) => T;
  /** Decrypts an encrypted JSONB envelope, or returns legacy plaintext JSON unchanged. */
  decryptJson: <T>(field: string, stored: T) => T;
  /** Encrypts a credential/secret with the organisation's DEK. */
  encryptSecret: (field: string, plain: string) => string;
  /** Decrypts an org-DEK secret, falling back to the legacy global key (`crypto.ts`) for unmigrated rows. */
  decryptSecret: (field: string, stored: string) => string;
  /** Computes a deterministic HMAC-SHA256 blind index keyed by the org DEK. */
  hmacIndex: (field: string, value: string) => string;
};

/** Builds an `OrgCrypto` bound to an organisation ID and raw 32-byte DEK. */
export function createOrgCryptoForKey(organizationId: string, dek: Buffer): OrgCrypto {
  const encrypt = (field: string, plain: string): string =>
    encryptRaw(dek, Buffer.from(plain, 'utf8'), fieldAad(organizationId, field));

  const decrypt = (field: string, stored: string): string => {
    if (!isEncryptedValue(stored)) return stored;
    return decryptRaw(dek, stored, fieldAad(organizationId, field)).toString('utf8');
  };

  const encryptNullable = (field: string, plain: string | null | undefined): string | null =>
    plain == null ? null : encrypt(field, plain);

  const decryptNullable = (field: string, stored: string | null | undefined): string | null =>
    stored == null ? null : decrypt(field, stored);

  const encryptArray = (field: string, values: readonly string[]): string[] =>
    values.map((value) => encrypt(field, value));

  const decryptArray = (field: string, values: readonly string[]): string[] =>
    values.map((value) => decrypt(field, value));

  const encryptNullableArray = (
    field: string,
    values: readonly string[] | null | undefined,
  ): string[] | null => (values == null ? null : encryptArray(field, values));

  const decryptNullableArray = (
    field: string,
    values: readonly string[] | null | undefined,
  ): string[] | null => (values == null ? null : decryptArray(field, values));

  const encryptJson = <T>(field: string, value: T): T =>
    ({
      __enc: 'v1',
      data: encrypt(field, JSON.stringify(value)),
    }) as unknown as T;

  const decryptJson = <T>(field: string, stored: T): T => {
    if (!isEncryptedJson(stored)) return stored;
    return JSON.parse(decrypt(field, stored.data)) as T;
  };

  const encryptSecret = (field: string, plain: string): string => encrypt(field, plain);

  const decryptSecret = (field: string, stored: string): string => {
    if (isEncryptedValue(stored)) {
      return decryptRaw(dek, stored, fieldAad(organizationId, field)).toString('utf8');
    }
    return decryptLegacyGlobal(stored);
  };

  const hmacIndex = (field: string, value: string): string =>
    createHmac('sha256', dek).update(`${field}:${value}`, 'utf8').digest('base64url');

  return {
    organizationId,
    encrypt,
    decrypt,
    encryptNullable,
    decryptNullable,
    encryptArray,
    decryptArray,
    encryptNullableArray,
    decryptNullableArray,
    encryptJson,
    decryptJson,
    encryptSecret,
    decryptSecret,
    hmacIndex,
  };
}

// ── Bounded in-memory cache of unwrapped DEKs ──────────────────────────────

type CachedKey = {
  crypto: OrgCrypto;
  version: number;
  expiresAt: number;
};

const cache = new Map<string, CachedKey>();
const inFlight = new Map<string, Promise<OrgCrypto>>();

function getCached(organizationId: string): OrgCrypto | undefined {
  const entry = cache.get(organizationId);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(organizationId);
    return undefined;
  }
  // Refresh LRU recency.
  cache.delete(organizationId);
  cache.set(organizationId, entry);
  return entry.crypto;
}

function setCached(organizationId: string, crypto: OrgCrypto, version: number) {
  cache.delete(organizationId);
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(organizationId, { crypto, version, expiresAt: Date.now() + CACHE_TTL_MS });
}

/** Removes one organisation's cached DEK (e.g. after deletion or master-key rotation). */
export function invalidateOrgKey(organizationId: string) {
  cache.delete(organizationId);
}

/** Clears every cached organisation DEK (used between tests). */
export function clearOrgKeyCache() {
  cache.clear();
  inFlight.clear();
}

async function loadOrProvisionOrgCrypto(organizationId: string): Promise<OrgCrypto> {
  const [org] = await db
    .select({
      id: organisations.id,
      encryptionSalt: organisations.encryptionSalt,
      encryptedDek: organisations.encryptedDek,
      encryptionKeyVersion: organisations.encryptionKeyVersion,
    })
    .from(organisations)
    .where(eq(organisations.id, organizationId));

  if (!org) throw new Error(`Organisation ${organizationId} not found`);

  if (org.encryptionSalt && org.encryptedDek) {
    const { dek } = unwrapOrgDek(org.encryptedDek, organizationId, org.encryptionSalt);
    const crypto = createOrgCryptoForKey(organizationId, dek);
    setCached(organizationId, crypto, org.encryptionKeyVersion ?? 1);
    return crypto;
  }

  // Lazily provision a salt + wrapped DEK atomically so concurrent requests or
  // server instances never overwrite each other's key.
  const generated = generateOrgKeyMaterial(organizationId);
  const [provisioned] = await db
    .update(organisations)
    .set({
      encryptionSalt: generated.salt,
      encryptedDek: generated.encryptedDek,
      encryptionKeyVersion: 1,
    })
    .where(and(eq(organisations.id, organizationId), isNull(organisations.encryptedDek)))
    .returning({
      encryptionSalt: organisations.encryptionSalt,
      encryptedDek: organisations.encryptedDek,
      encryptionKeyVersion: organisations.encryptionKeyVersion,
    });

  if (provisioned?.encryptionSalt && provisioned.encryptedDek) {
    const crypto = createOrgCryptoForKey(organizationId, generated.dek);
    setCached(organizationId, crypto, provisioned.encryptionKeyVersion ?? 1);
    return crypto;
  }

  // Another concurrent call provisioned the key first — read and unwrap it.
  const [reread] = await db
    .select({
      encryptionSalt: organisations.encryptionSalt,
      encryptedDek: organisations.encryptedDek,
      encryptionKeyVersion: organisations.encryptionKeyVersion,
    })
    .from(organisations)
    .where(eq(organisations.id, organizationId));

  if (!reread?.encryptionSalt || !reread.encryptedDek) {
    throw new Error(`Could not provision encryption key for organisation ${organizationId}`);
  }
  const { dek } = unwrapOrgDek(reread.encryptedDek, organizationId, reread.encryptionSalt);
  const crypto = createOrgCryptoForKey(organizationId, dek);
  setCached(organizationId, crypto, reread.encryptionKeyVersion ?? 1);
  return crypto;
}

/**
 * Ensures the organisation has a salt and wrapped DEK in the database and
 * returns a bound `OrgCrypto` instance (served from memory when cached).
 */
export async function getOrgCrypto(organizationId: string): Promise<OrgCrypto> {
  const cached = getCached(organizationId);
  if (cached) return cached;

  let pending = inFlight.get(organizationId);
  if (!pending) {
    pending = loadOrProvisionOrgCrypto(organizationId).finally(() => {
      inFlight.delete(organizationId);
    });
    inFlight.set(organizationId, pending);
  }
  return pending;
}

/** Provisions an organisation's encryption salt and DEK if missing. */
export async function ensureOrgKey(organizationId: string): Promise<void> {
  await getOrgCrypto(organizationId);
}

/**
 * Loads `OrgCrypto` instances for a set of organisation IDs (deduplicated),
 * useful for cross-organisation reads such as account data export and jobs.
 */
export async function getOrgCryptoMap(organizationIds: Iterable<string>): Promise<Map<string, OrgCrypto>> {
  const unique = [...new Set(organizationIds)];
  const entries = await Promise.all(
    unique.map(async (id) => [id, await getOrgCrypto(id)] as const),
  );
  return new Map(entries);
}

/**
 * Re-wraps an organisation's DEK under the current primary master key if it
 * was wrapped under a fallback key (or if `force` is true). Returns whether
 * the row was updated.
 */
export async function rewrapOrgDek(
  organizationId: string,
  { force = false, masterKeys = getMasterKeys() }: { force?: boolean; masterKeys?: MasterKeys } = {},
): Promise<boolean> {
  const [org] = await db
    .select({
      encryptionSalt: organisations.encryptionSalt,
      encryptedDek: organisations.encryptedDek,
      encryptionKeyVersion: organisations.encryptionKeyVersion,
    })
    .from(organisations)
    .where(eq(organisations.id, organizationId));

  if (!org) return false;
  if (!org.encryptionSalt || !org.encryptedDek) {
    await ensureOrgKey(organizationId);
    return true;
  }

  const { dek, usedFallback } = unwrapOrgDek(
    org.encryptedDek,
    organizationId,
    org.encryptionSalt,
    masterKeys,
  );
  if (!usedFallback && !force) return false;

  const newSalt = randomBytes(SALT_BYTES).toString('base64url');
  const rewrapped = wrapOrgDek(dek, organizationId, newSalt, masterKeys.primary);
  const nextVersion = (org.encryptionKeyVersion ?? 1) + 1;
  await db
    .update(organisations)
    .set({
      encryptionSalt: newSalt,
      encryptedDek: rewrapped,
      encryptionKeyVersion: nextVersion,
    })
    .where(eq(organisations.id, organizationId));

  invalidateOrgKey(organizationId);
  return true;
}
