import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from './config.ts';

export type MasterKeys = {
  primary: string;
  fallbacks: string[];
};

/**
 * Resolves the master key used to encrypt instance secrets and wrap
 * per-organisation data encryption keys, plus any fallback keys accepted for
 * decryption during rotation (ENCRYPTION_KEY_PREVIOUS and AUTH_SECRET when a
 * dedicated ENCRYPTION_KEY was added later).
 */
export function resolveMasterKeys(env: {
  AUTH_SECRET: string;
  ENCRYPTION_KEY?: string;
  ENCRYPTION_KEY_PREVIOUS?: string;
}): MasterKeys {
  const primary = env.ENCRYPTION_KEY ?? env.AUTH_SECRET;
  const candidates = [env.ENCRYPTION_KEY_PREVIOUS, env.AUTH_SECRET].filter(
    (value): value is string => Boolean(value) && value !== primary,
  );
  return { primary, fallbacks: [...new Set(candidates)] };
}

export const getMasterKeys = (): MasterKeys => resolveMasterKeys(config);

const storedSecretKey = (masterKey: string) =>
  Buffer.from(hkdfSync('sha256', masterKey, '', 'openscrum:stored-secrets', 32));

// Instance-wide secrets (such as secret instance settings and instance
// webhooks) are encrypted before they reach the database. Organisation-scoped
// secrets and content use per-organisation keys instead (see org-crypto.ts).
const masterKeys = getMasterKeys();
const primaryKey = storedSecretKey(masterKeys.primary);
const fallbackKeys = masterKeys.fallbacks.map(storedSecretKey);

function decryptWithSecretKey(key: Buffer, stored: string): string {
  const [iv, tag, data] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !data) throw new Error('Malformed encrypted value');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', primaryKey, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
}

/** Throws if the value was not produced by `encrypt` with the current (or a fallback) key. */
export function decrypt(stored: string): string {
  try {
    return decryptWithSecretKey(primaryKey, stored);
  } catch (primaryError) {
    for (const key of fallbackKeys) {
      try {
        return decryptWithSecretKey(key, stored);
      } catch {
        // Try the next fallback key.
      }
    }
    throw primaryError;
  }
}

/**
 * Re-encrypts an instance-level secret with the current primary key if it was
 * encrypted with a fallback key. Returns null if it is already on the primary key.
 */
export function reencryptInstanceSecret(stored: string): string | null {
  try {
    decryptWithSecretKey(primaryKey, stored);
    return null;
  } catch {
    const plain = decrypt(stored);
    return encrypt(plain);
  }
}
