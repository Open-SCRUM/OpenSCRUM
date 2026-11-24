import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from './config.ts';

// Secrets that OpenSCRUM has to store and use later, such as the tokens for
// connected issue trackers, are encrypted before they reach the database. The
// key is derived from AUTH_SECRET, so changing that setting makes previously
// stored secrets unreadable and the trackers must be connected again.
const key = Buffer.from(hkdfSync('sha256', config.AUTH_SECRET, '', 'openscrum:stored-secrets', 32));

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
}

/** Throws if the value was not produced by `encrypt` with the current key. */
export function decrypt(stored: string): string {
  const [iv, tag, data] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !data) throw new Error('Malformed encrypted value');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}
