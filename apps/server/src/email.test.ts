import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  activeOrganisation,
  db,
  sql,
  createOrganisation,
  hosted,
  hostedWithEmail,
  linkSentTo,
  outbox,
  selfHostedWithEmail,
  selfHostedWithFailingEmail,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';

const signIn = (call: Visitor, email: string, password = 'correct horse battery') =>
  call('POST', '/api/auth/sign-in/email', { email, password });

const isSignedIn = async (call: Visitor) =>
  (await call('GET', '/api/auth/get-session')).json() !== null;

/** Signs up and confirms the address, leaving `call` signed in. */
async function verifiedAccount(call: Visitor, email: string) {
  await signUp(call, email);
  await call('GET', linkSentTo(email));
}

describe('without email', () => {
  test('the instance says it does not send email', async () => {
    assert.equal((await visitor(hosted)('GET', '/api/instance')).json().sendsEmail, false);
  });

  test('signing up signs straight in, unverified', async () => {
    const person = visitor(hosted);
    assert.equal((await signUp(person, 'person@example.com')).statusCode, 200);
    assert.equal(await isSignedIn(person), true);
    assert.equal(outbox.length, 0);
  });

  test('an invitation is created but not emailed', async () => {
    const owner = visitor(hosted);
    await signUp(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    const invited = await owner('POST', '/api/auth/organization/invite-member', {
      email: 'invited@example.com',
      role: 'member',
    });
    assert.equal(invited.statusCode, 200);
    assert.equal(outbox.length, 0);
  });

  test('a password reset cannot be requested', async () => {
    const person = visitor(hosted);
    await signUp(person, 'person@example.com');
    const requested = await person('POST', '/api/auth/request-password-reset', {
      email: 'person@example.com',
      redirectTo: '/reset-password',
    });
    assert.ok(requested.statusCode >= 400);
    assert.equal(outbox.length, 0);
  });
});

describe('with email', () => {
  test('the instance says it sends email', async () => {
    assert.equal((await visitor(hostedWithEmail)('GET', '/api/instance')).json().sendsEmail, true);
  });

  test('a new account must confirm its address before signing in', async () => {
    const person = visitor(hostedWithEmail);

    assert.equal((await signUp(person, 'person@example.com')).statusCode, 200);
    assert.equal(await isSignedIn(person), false);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0]!.to, 'person@example.com');
    assert.equal(outbox[0]!.subject, 'Confirm your email address for OpenSCRUM');

    // Trying to sign in first is refused, and sends a fresh link.
    const refused = await signIn(person, 'person@example.com');
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().code, 'EMAIL_NOT_VERIFIED');
    assert.equal(outbox.length, 2);

    // Following the link confirms the address and signs them in.
    const confirmed = await person('GET', linkSentTo('person@example.com'));
    assert.equal(confirmed.statusCode, 302);
    assert.equal(await isSignedIn(person), true);
    assert.equal((await createOrganisation(person, 'Acme')).statusCode, 200);
  });

  test('a link that has been tampered with confirms nothing', async () => {
    const person = visitor(hostedWithEmail);
    await signUp(person, 'person@example.com');
    const link = linkSentTo('person@example.com').replace(/token=[^&]+/, 'token=forged');

    await person('GET', link);
    assert.equal((await signIn(person, 'person@example.com')).statusCode, 403);
  });

  test('a forgotten password can be reset by email', async () => {
    const person = visitor(hostedWithEmail);
    await verifiedAccount(person, 'person@example.com');

    const stranger = visitor(hostedWithEmail);
    const requested = await stranger('POST', '/api/auth/request-password-reset', {
      email: 'person@example.com',
      redirectTo: '/reset-password',
    });
    assert.equal(requested.statusCode, 200);
    assert.equal(outbox.at(-1)!.subject, 'Reset your OpenSCRUM password');

    // The emailed link sends the browser to the reset page with a token.
    const opened = await stranger('GET', linkSentTo('person@example.com'));
    assert.equal(opened.statusCode, 302);
    const token = new URL(opened.headers.location!, 'http://x').searchParams.get('token');
    assert.ok(token);

    const reset = await stranger('POST', '/api/auth/reset-password', {
      token,
      newPassword: 'a brand new password',
    });
    assert.equal(reset.statusCode, 200);

    // The old password no longer works, the new one does, and the session
    // that was open before the reset has been signed out.
    assert.equal((await signIn(stranger, 'person@example.com')).statusCode, 401);
    assert.equal((await signIn(stranger, 'person@example.com', 'a brand new password')).statusCode, 200);
    assert.equal(await isSignedIn(person), false);

    // A reset link only works once.
    const again = await stranger('POST', '/api/auth/reset-password', {
      token,
      newPassword: 'yet another password',
    });
    assert.equal(again.statusCode, 400);
  });

  test('asking to reset an unknown address looks the same and sends nothing', async () => {
    const stranger = visitor(hostedWithEmail);
    const requested = await stranger('POST', '/api/auth/request-password-reset', {
      email: 'nobody@example.com',
      redirectTo: '/reset-password',
    });
    assert.equal(requested.statusCode, 200);
    assert.equal(outbox.length, 0);
  });

  test('an invited person confirms their address, then joins', async () => {
    const owner = visitor(selfHostedWithEmail);
    await verifiedAccount(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    const { id: invitationId, organizationId } = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'invited@example.com',
        role: 'member',
      })
    ).json();

    const invited = visitor(selfHostedWithEmail);
    const signedUp = await signUp(invited, 'invited@example.com', {
      invitationId,
      callbackURL: `/invitations/${invitationId}`,
    });
    assert.equal(signedUp.statusCode, 200);
    assert.equal(await isSignedIn(invited), false);

    // The link brings them back to the invitation, signed in.
    const confirmed = await invited('GET', linkSentTo('invited@example.com'));
    assert.equal(confirmed.headers.location, `/invitations/${invitationId}`);
    const accepted = await invited('POST', '/api/auth/organization/accept-invitation', {
      invitationId,
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(await activeOrganisation(invited), organizationId);
  });

  test('sign-up is still by invitation only on a self-hosted install', async () => {
    await signUp(visitor(selfHostedWithEmail), 'owner@example.com');
    const stranger = visitor(selfHostedWithEmail);
    assert.equal((await signUp(stranger, 'stranger@example.com')).statusCode, 403);
  });

  test('an invitation is emailed with a link to accept it', async () => {
    const owner = visitor(selfHostedWithEmail);
    await verifiedAccount(owner, 'owner@example.com');
    await createOrganisation(owner, 'Acme');
    const { id } = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'Invited@Example.com',
        role: 'member',
      })
    ).json();

    const email = outbox.at(-1)!;
    assert.equal(email.to, 'invited@example.com');
    assert.equal(email.subject, 'Join Acme on OpenSCRUM');
    assert.match(email.text, /has invited you to join Acme/);
    assert.equal(linkSentTo('invited@example.com'), `/invitations/${id}`);
  });

  test('if the invitation email cannot be sent, the inviter is told and the link still works', async (t) => {
    t.mock.method(console, 'error', () => {});
    const owner = visitor(selfHostedWithFailingEmail);
    // Sending fails, so the owner's own address cannot be confirmed by email;
    // the first account on a self-hosted install is confirmed here directly.
    await signUp(owner, 'owner@example.com');
    await db.execute(sql`update users set email_verified = true`);
    await owner('POST', '/api/auth/sign-in/email', {
      email: 'owner@example.com',
      password: 'correct horse battery',
    });
    await createOrganisation(owner, 'Acme');

    const invited = await owner('POST', '/api/auth/organization/invite-member', {
      email: 'invited@example.com',
      role: 'member',
    });
    assert.equal(invited.statusCode, 502);
    assert.match(invited.json().message, /could not be sent/);

    const [invitation] = await db.execute<{ id: string }>(
      sql`select id from invitations where email = 'invited@example.com' and status = 'pending'`,
    );
    assert.ok(invitation);
    assert.equal(
      (await visitor(selfHostedWithFailingEmail)('GET', `/api/invitations/${invitation.id}`)).statusCode,
      200,
    );
  });
});
