import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { db, createOrganisation, hosted, signUp, visitor } from './testing.ts';
import { encrypt as encryptLegacyGlobal, resolveMasterKeys } from './crypto.ts';
import { organisations } from './db/schema.ts';
import {
  clearOrgKeyCache,
  createOrgCryptoForKey,
  deriveOrgKek,
  generateOrgKeyMaterial,
  getOrgCrypto,
  isEncryptedJson,
  isEncryptedValue,
  ORG_CIPHERTEXT_PREFIX,
  rewrapOrgDek,
  unwrapOrgDek,
} from './org-crypto.ts';

describe('per-organisation encryption at rest', () => {
  test('two organisations derive distinct KEKs and DEKs and cannot decrypt each other', () => {
    const masterKey = 'm'.repeat(48);
    const orgA = randomUUID();
    const orgB = randomUUID();
    const matA = generateOrgKeyMaterial(orgA, masterKey);
    const matB = generateOrgKeyMaterial(orgB, masterKey);

    assert.notEqual(matA.salt, matB.salt);
    assert.notDeepEqual(matA.dek, matB.dek);
    assert.notDeepEqual(
      deriveOrgKek(masterKey, orgA, matA.salt),
      deriveOrgKek(masterKey, orgB, matB.salt),
    );

    const cryptoA = createOrgCryptoForKey(orgA, matA.dek);
    const cryptoB = createOrgCryptoForKey(orgB, matB.dek);

    const ciphertext = cryptoA.encrypt('planning_stories.title', 'Secret roadmap item');
    assert.ok(ciphertext.startsWith(ORG_CIPHERTEXT_PREFIX));
    assert.ok(isEncryptedValue(ciphertext));
    assert.ok(!ciphertext.includes('Secret roadmap item'));

    assert.equal(cryptoA.decrypt('planning_stories.title', ciphertext), 'Secret roadmap item');
    // Different org cannot decrypt.
    assert.throws(() => cryptoB.decrypt('planning_stories.title', ciphertext));
    // Same org cannot swap ciphertext into a different column (AAD check).
    assert.throws(() => cryptoA.decrypt('planning_stories.description', ciphertext));
  });

  test('tampered ciphertext fails closed while legacy plaintext passes through', () => {
    const orgId = randomUUID();
    const { dek } = generateOrgKeyMaterial(orgId, 'm'.repeat(48));
    const crypto = createOrgCryptoForKey(orgId, dek);

    // Legacy plaintext is returned unchanged.
    assert.equal(crypto.decrypt('retrospective_cards.text', 'Plain legacy card'), 'Plain legacy card');
    assert.equal(crypto.decryptNullable('planning_stories.description', null), null);

    // Tampering with ciphertext body throws.
    const encrypted = crypto.encrypt('retrospective_cards.text', 'Confidential note');
    const parts = encrypted.slice(ORG_CIPHERTEXT_PREFIX.length).split('.');
    const bodyBytes = Buffer.from(parts[2]!, 'base64url');
    bodyBytes[0] = (bodyBytes[0] ?? 0) ^ 0xff;
    const flipped = `${ORG_CIPHERTEXT_PREFIX}${parts[0]}.${parts[1]}.${bodyBytes.toString('base64url')}`;
    assert.throws(() => crypto.decrypt('retrospective_cards.text', flipped));
  });

  test('arrays, JSONB envelopes, HMAC blind indexes, and legacy global secrets round-trip', () => {
    const orgId = randomUUID();
    const { dek } = generateOrgKeyMaterial(orgId, 'm'.repeat(48));
    const crypto = createOrgCryptoForKey(orgId, dek);

    const labels = crypto.encryptArray('planning_stories.labels', ['security', 'p0']);
    assert.equal(labels.length, 2);
    assert.ok(labels.every(isEncryptedValue));
    assert.deepEqual(crypto.decryptArray('planning_stories.labels', labels), ['security', 'p0']);

    const json = crypto.encryptJson('standup_answers.answers', ['Finished auth', 'Working on crypto']);
    assert.ok(isEncryptedJson(json));
    assert.deepEqual(crypto.decryptJson('standup_answers.answers', json), [
      'Finished auth',
      'Working on crypto',
    ]);
    // Legacy plaintext JSON passes through.
    assert.deepEqual(crypto.decryptJson('standup_answers.answers', ['Legacy answer']), ['Legacy answer']);

    // Blind index is deterministic for same org/field/value and distinct across values.
    const h1 = crypto.hmacIndex('refinement_split_issues.title', 'Split A');
    const h2 = crypto.hmacIndex('refinement_split_issues.title', 'Split A');
    const h3 = crypto.hmacIndex('refinement_split_issues.title', 'Split B');
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);

    // Legacy global-key secret decrypts seamlessly; newly encrypted secrets use org DEK.
    const legacySecret = encryptLegacyGlobal('lin_api_legacy_token');
    assert.equal(crypto.decryptSecret('tracker_connections.encrypted_token', legacySecret), 'lin_api_legacy_token');
    const orgSecret = crypto.encryptSecret('tracker_connections.encrypted_token', 'lin_api_org_token');
    assert.ok(isEncryptedValue(orgSecret));
    assert.equal(crypto.decryptSecret('tracker_connections.encrypted_token', orgSecret), 'lin_api_org_token');
  });

  test('new organisations automatically receive a unique salt and wrapped DEK', async () => {
    const alice = visitor(hosted);
    await signUp(alice, 'alice@example.com');
    const org1 = (await createOrganisation(alice, 'Org One')).json();
    const org2 = (await createOrganisation(alice, 'Org Two')).json();

    const [row1] = await db.select().from(organisations).where(eq(organisations.id, org1.id));
    const [row2] = await db.select().from(organisations).where(eq(organisations.id, org2.id));

    assert.ok(row1?.encryptionSalt);
    assert.ok(row1?.encryptedDek);
    assert.equal(row1?.encryptionKeyVersion, 1);
    assert.ok(row2?.encryptionSalt);
    assert.ok(row2?.encryptedDek);
    assert.notEqual(row1.encryptionSalt, row2.encryptionSalt);
    assert.notEqual(row1.encryptedDek, row2.encryptedDek);
  });

  test('lazy provisioning converges under concurrent calls and master-key rotation preserves decryption', async () => {
    const alice = visitor(hosted);
    await signUp(alice, 'alice@example.com');
    const org = (await createOrganisation(alice, 'Rotate Corp')).json();

    // Simulate a pre-existing legacy organisation with null encryption columns.
    await db
      .update(organisations)
      .set({ encryptionSalt: null, encryptedDek: null, encryptionKeyVersion: null })
      .where(eq(organisations.id, org.id));
    clearOrgKeyCache();

    // Concurrent calls must converge on the exact same DEK.
    const [c1, c2, c3] = await Promise.all([
      getOrgCrypto(org.id),
      getOrgCrypto(org.id),
      getOrgCrypto(org.id),
    ]);
    const ct = c1.encrypt('sprints.name', 'Sprint 42');
    assert.equal(c2.decrypt('sprints.name', ct), 'Sprint 42');
    assert.equal(c3.decrypt('sprints.name', ct), 'Sprint 42');

    // Rotate master key from original key -> newKey without touching ciphertext.
    const oldKeys = resolveMasterKeys({ AUTH_SECRET: process.env.AUTH_SECRET ?? 'x'.repeat(32) });
    const newMasterKey = 'n'.repeat(48);
    const rotationKeys = { primary: newMasterKey, fallbacks: [oldKeys.primary] };

    const rotated = await rewrapOrgDek(org.id, { masterKeys: rotationKeys });
    assert.equal(rotated, true);

    const [afterRow] = await db.select().from(organisations).where(eq(organisations.id, org.id));
    assert.equal(afterRow?.encryptionKeyVersion, 2);

    // Unwrapping with ONLY the new master key succeeds and decrypts old ciphertext!
    const { dek, usedFallback } = unwrapOrgDek(
      afterRow!.encryptedDek!,
      org.id,
      afterRow!.encryptionSalt!,
      { primary: newMasterKey, fallbacks: [] },
    );
    assert.equal(usedFallback, false);
    const afterCrypto = createOrgCryptoForKey(org.id, dek);
    assert.equal(afterCrypto.decrypt('sprints.name', ct), 'Sprint 42');
  });
});
