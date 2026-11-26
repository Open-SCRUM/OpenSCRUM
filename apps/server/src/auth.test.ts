import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  activeOrganisation,
  createOrganisation,
  hosted,
  listMembers,
  organisationWithInvitation,
  organisationWithMember,
  removeMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from './testing.ts';

/** Everyone in the organisation and their role, e.g. { 'owner@example.com': 'owner' }. */
const roles = async (call: Visitor) =>
  Object.fromEntries((await listMembers(call)).map((member) => [member.user.email, member.role]));

const setRole = (call: Visitor, memberId: string, role: string) =>
  call('POST', '/api/auth/organization/update-member-role', { memberId, role });

const ownerAndMember = { 'owner@example.com': 'owner', 'member@example.com': 'member' };

describe('single organisation (self-hosted)', () => {
  test('the first person can sign up and create the organisation', async () => {
    const owner = visitor(selfHosted);
    assert.deepEqual((await owner('GET', '/api/instance')).json(), {
      signUpOpen: true,
      organisationCreationOpen: true,
      sendsEmail: false,
      signInProviders: [],
      sourceUrl: 'https://github.com/Open-SCRUM/OpenSCRUM',
    });

    assert.equal((await signUp(owner, 'owner@example.com')).statusCode, 200);
    const organisation = await createOrganisation(owner, 'Acme');
    assert.equal(organisation.statusCode, 200);
    assert.equal(await activeOrganisation(owner), organisation.json().id);

    assert.deepEqual((await owner('GET', '/api/instance')).json(), {
      signUpOpen: false,
      organisationCreationOpen: false,
      sendsEmail: false,
      signInProviders: [],
      sourceUrl: 'https://github.com/Open-SCRUM/OpenSCRUM',
    });
  });

  test('nobody else can sign up without an invitation', async () => {
    await organisationWithInvitation(selfHosted, 'invited@example.com');
    const stranger = visitor(selfHosted);

    assert.equal((await signUp(stranger, 'stranger@example.com')).statusCode, 403);
    // Knowing an invited address is not enough without the invitation id.
    assert.equal((await signUp(stranger, 'invited@example.com')).statusCode, 403);
  });

  test('an invitation only works for the email it was sent to', async () => {
    const { invitationId } = await organisationWithInvitation(selfHosted, 'invited@example.com');
    const stranger = visitor(selfHosted);

    assert.equal((await signUp(stranger, 'stranger@example.com', { invitationId })).statusCode, 403);
    assert.equal(
      (await signUp(stranger, 'stranger@example.com', { invitationId: 'not-an-id' })).statusCode,
      403,
    );
  });

  test('an invited person can sign up and join the organisation', async () => {
    const { organisationId, invitationId } = await organisationWithInvitation(
      selfHosted,
      'invited@example.com',
    );
    const invited = visitor(selfHosted);

    const details = await invited('GET', `/api/invitations/${invitationId}`);
    assert.deepEqual(details.json(), { email: 'invited@example.com', organisationName: 'Acme' });

    assert.equal((await signUp(invited, 'invited@example.com', { invitationId })).statusCode, 200);
    const accepted = await invited('POST', '/api/auth/organization/accept-invitation', {
      invitationId,
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(await activeOrganisation(invited), organisationId);

    // The invitation is used up.
    assert.equal((await invited('GET', `/api/invitations/${invitationId}`)).statusCode, 404);
  });

  test('a second organisation cannot be created', async () => {
    const { owner } = await organisationWithInvitation(selfHosted, 'invited@example.com');
    assert.equal((await createOrganisation(owner, 'Second')).statusCode, 403);
  });

  test('signing in again starts in the organisation', async () => {
    const { organisationId } = await organisationWithInvitation(selfHosted, 'invited@example.com');
    const returning = visitor(selfHosted);
    const signedIn = await returning('POST', '/api/auth/sign-in/email', {
      email: 'owner@example.com',
      password: 'correct horse battery',
    });
    assert.equal(signedIn.statusCode, 200);
    assert.equal(await activeOrganisation(returning), organisationId);
  });
});

describe('member management', () => {
  test('an owner can change a role and remove a member', async () => {
    const { owner, memberId } = await organisationWithMember(selfHosted);

    assert.equal((await setRole(owner, memberId, 'admin')).statusCode, 200);
    assert.deepEqual(await roles(owner), { ...ownerAndMember, 'member@example.com': 'admin' });

    assert.equal((await removeMember(owner, memberId)).statusCode, 200);
    assert.deepEqual(await roles(owner), { 'owner@example.com': 'owner' });
  });

  test('a member cannot manage people or invitations', async () => {
    const { owner, member, ownerId, memberId } = await organisationWithMember(selfHosted);
    const pending = (
      await owner('POST', '/api/auth/organization/invite-member', {
        email: 'pending@example.com',
        role: 'member',
      })
    ).json();

    const attempts = [
      await setRole(member, memberId, 'admin'),
      await removeMember(member, ownerId),
      await member('POST', '/api/auth/organization/invite-member', {
        email: 'friend@example.com',
        role: 'member',
      }),
      await member('POST', '/api/auth/organization/cancel-invitation', {
        invitationId: pending.id,
      }),
    ];
    for (const attempt of attempts) assert.ok(attempt.statusCode >= 400, attempt.body);

    assert.deepEqual(await roles(owner), ownerAndMember);
    assert.equal((await owner('GET', `/api/invitations/${pending.id}`)).statusCode, 200);
  });

  test('an admin cannot remove or demote the owner', async () => {
    const { owner, member: admin, ownerId, memberId } = await organisationWithMember(selfHosted);
    await setRole(owner, memberId, 'admin');

    assert.ok((await removeMember(admin, ownerId)).statusCode >= 400);
    assert.ok((await setRole(admin, ownerId, 'member')).statusCode >= 400);
    assert.deepEqual(await roles(owner), { ...ownerAndMember, 'member@example.com': 'admin' });
  });

  test('the organisation always keeps an owner', async () => {
    const { owner, ownerId } = await organisationWithMember(selfHosted);

    assert.ok((await setRole(owner, ownerId, 'member')).statusCode >= 400);
    assert.ok((await removeMember(owner, ownerId)).statusCode >= 400);
    assert.deepEqual(await roles(owner), ownerAndMember);
  });

  test('a cancelled invitation can no longer be used', async () => {
    const { owner, invitationId } = await organisationWithInvitation(
      selfHosted,
      'invited@example.com',
    );

    const cancelled = await owner('POST', '/api/auth/organization/cancel-invitation', {
      invitationId,
    });
    assert.equal(cancelled.statusCode, 200);

    const invited = visitor(selfHosted);
    assert.equal((await invited('GET', `/api/invitations/${invitationId}`)).statusCode, 404);
    assert.equal((await signUp(invited, 'invited@example.com', { invitationId })).statusCode, 403);
  });
});

describe('organisation accent colour', () => {
  const setAccent = (call: Visitor, accentColor: unknown) =>
    call('POST', '/api/auth/organization/update', { data: { accentColor } });
  const accentOf = async (call: Visitor) =>
    (await call('GET', '/api/auth/organization/get-full-organization')).json().accentColor;

  test('owners and admins can set it, and everyone sees it', async () => {
    const { owner, member, memberId } = await organisationWithMember(selfHosted);
    assert.equal(await accentOf(member), null);

    assert.equal((await setAccent(owner, '#14b8a6')).statusCode, 200);
    assert.equal(await accentOf(member), '#14b8a6');

    await setRole(owner, memberId, 'admin');
    assert.equal((await setAccent(member, '#F43F5E')).statusCode, 200);
    assert.equal(await accentOf(owner), '#F43F5E');
  });

  test('members cannot change it', async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.ok((await setAccent(member, '#14b8a6')).statusCode >= 400);
    assert.equal(await accentOf(owner), null);
  });

  test('only plain hex colours are accepted', async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const value of ['teal', '#fff', '#12345g', 'red; background: url(//evil.example)', 42]) {
      assert.ok((await setAccent(owner, value)).statusCode >= 400, String(value));
    }
    assert.equal(await accentOf(owner), null);
  });
});

describe('multi-tenant (hosted)', () => {
  test('anyone can sign up and create their own organisation', async () => {
    const first = visitor(hosted);
    const second = visitor(hosted);

    assert.equal((await signUp(first, 'first@example.com')).statusCode, 200);
    assert.equal((await createOrganisation(first, 'Acme')).statusCode, 200);
    assert.equal((await signUp(second, 'second@example.com')).statusCode, 200);
    assert.equal((await createOrganisation(second, 'Globex')).statusCode, 200);

    assert.notEqual(await activeOrganisation(first), await activeOrganisation(second));
    assert.deepEqual((await second('GET', '/api/instance')).json(), {
      signUpOpen: true,
      organisationCreationOpen: true,
      sendsEmail: false,
      signInProviders: [],
      sourceUrl: 'https://github.com/Open-SCRUM/OpenSCRUM',
    });
  });
});
