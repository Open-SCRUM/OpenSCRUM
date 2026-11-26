import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { organization } from 'better-auth/plugins';
import {
  accentColorSchema,
  localeSchema,
  SIGN_IN_PROVIDERS,
  signInProviderNames,
  type SignInMethod,
  type SignInProvider,
} from '@openscrum/shared';
import { and, asc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from './config.ts';
import { db } from './db/client.ts';
import * as schema from './db/schema.ts';
import { recordEmailOutcome } from './operator-dashboard.ts';
import { createSendEmail, linkEmail, savedLocaleOf, type SendEmail } from './email.ts';
import { emailTemplates } from './emails/index.ts';
import { followSettings, isListedAdmin, signInProviderApps } from './instance-settings.ts';
import { announceOrganisation, announceSignUp, forgetAccount } from './instance-webhooks.ts';
import { setupGate, type SetupGate } from './setup.ts';
import { CLIENT_ADDRESS_HEADER } from './trusted-proxies.ts';
import { domainOf, findClaim, type DomainClaim } from './sign-in/claims.ts';

/** A pending, unexpired invitation, or undefined. */
export async function findPendingInvitation(id: string) {
  if (!z.uuid().safeParse(id).success) return undefined;
  const [invitation] = await db
    .select({
      email: schema.invitations.email,
      status: schema.invitations.status,
      expiresAt: schema.invitations.expiresAt,
      organisationName: schema.organisations.name,
    })
    .from(schema.invitations)
    .innerJoin(schema.organisations, eq(schema.organisations.id, schema.invitations.organizationId))
    .where(eq(schema.invitations.id, id));
  if (!invitation || invitation.status !== 'pending' || invitation.expiresAt < new Date()) {
    return undefined;
  }
  return invitation;
}

/** Whether any organisation has a pending, unexpired invitation for this address. */
async function isInvited(email: string) {
  const invited = await db.$count(
    schema.invitations,
    and(
      eq(sql`lower(${schema.invitations.email})`, email.toLowerCase()),
      eq(schema.invitations.status, 'pending'),
      gt(schema.invitations.expiresAt, new Date()),
    ),
  );
  return invited > 0;
}

/**
 * How Better Auth is making an account: with a password, or by someone's
 * first sign-in with a provider (its callback, or an ID token sent to sign-in).
 */
function signUpProvider(ctx: { path?: string; params?: unknown; body?: unknown } | null | undefined) {
  if (ctx?.path === '/sign-up/email') return 'password';
  const named = [
    (ctx?.params as Record<string, unknown> | undefined)?.id,
    (ctx?.body as Record<string, unknown> | undefined)?.provider,
  ];
  return SIGN_IN_PROVIDERS.find((provider) => named.includes(provider));
}

/** The language saved on a user, which the email callbacks' own types do not know about. */
const savedLocale = (user: object) => (user as { locale?: string | null }).locale;

/** Refuses an organisation change whose accent colour is not a plain hex colour. */
async function checkAccentColor({ organization }: { organization: Record<string, unknown> }) {
  const { accentColor } = organization;
  if (accentColor != null && !accentColorSchema.safeParse(accentColor).success) {
    throw new APIError('BAD_REQUEST', {
      message: 'The accent colour must be a hex colour such as #6366f1.',
    });
  }
}

/**
 * Refuses to delete an account that is the last owner of an organisation with
 * other members, who would be left without one. If they are its only member,
 * the organisation goes with them, so nothing is left that nobody can reach.
 */
async function checkCanDeleteAccount(userId: string) {
  const owned = await db
    .select({ organizationId: schema.members.organizationId, name: schema.organisations.name })
    .from(schema.members)
    .innerJoin(schema.organisations, eq(schema.organisations.id, schema.members.organizationId))
    .where(and(eq(schema.members.userId, userId), eq(schema.members.role, 'owner')));
  const alone: string[] = [];
  for (const { organizationId, name } of owned) {
    const [counts] = await db
      .select({
        others: sql<number>`count(*)::int`,
        otherOwners: sql<number>`count(*) filter (where ${schema.members.role} = 'owner')::int`,
      })
      .from(schema.members)
      .where(
        and(eq(schema.members.organizationId, organizationId), ne(schema.members.userId, userId)),
      );
    const { others = 0, otherOwners = 0 } = counts ?? {};
    if (otherOwners > 0) continue;
    if (others > 0) {
      throw new APIError('BAD_REQUEST', {
        message: `You are the only owner of ${name}. Make someone else an owner, or delete the organisation, before deleting your account.`,
      });
    }
    alone.push(organizationId);
  }
  if (alone.length > 0) {
    await db.delete(schema.organisations).where(inArray(schema.organisations.id, alone));
  }
}

/** Removes what other people's actions left behind that names this address: invitations and pending email links. */
async function removeTracesOf(email: string) {
  const address = email.toLowerCase();
  await db.delete(schema.invitations).where(eq(sql`lower(${schema.invitations.email})`, address));
  await db
    .delete(schema.verifications)
    .where(
      or(
        eq(sql`lower(${schema.verifications.identifier})`, address),
        sql`position(${address} in lower(${schema.verifications.value})) > 0`,
      ),
    );
}

/** An app registered with a sign-in provider. */
export type ProviderApp = { clientId: string; clientSecret: string };

export function createAuth({
  multiTenant,
  sendEmail,
  providers = {},
  setup,
}: {
  multiTenant: boolean;
  /** How to send email. Without it, addresses are not verified and passwords cannot be reset. */
  sendEmail?: SendEmail;
  /** The apps for signing in with Microsoft or Google. Each provider is offered only if given. */
  providers?: Partial<Record<SignInProvider, ProviderApp>>;
  /** Asks for the setup code before the very first account is created. Without it, no code is needed. */
  setup?: SetupGate;
}) {
  /** Whether anyone may create an account without an invitation. */
  const isSignUpOpen = async () => multiTenant || (await db.$count(schema.users)) === 0;

  /** With a single organisation, only the very first one may be created. */
  const isOrganisationCreationOpen = async () =>
    multiTenant || (await db.$count(schema.organisations)) === 0;

  /**
   * The connection whose provider everyone with this address must sign in
   * with, if any. If the instance stops offering that provider, its domains
   * go back to passwords rather than locking everyone out.
   */
  const claimFor = async (email: string) => {
    const claim = await findClaim(domainOf(email));
    return claim && providers[claim.provider] ? claim : undefined;
  };

  /**
   * At a claimed domain, a Microsoft or Google sign-in only counts as a
   * verified address if it comes from the tenant or Workspace that claimed it.
   * Without that, the sign-in cannot reach an existing account or create one,
   * so another tenant cannot pass itself off as someone at the domain.
   * Elsewhere the provider's own verdict stands.
   */
  const checkClaim = async (
    provider: SignInProvider,
    email: string | undefined,
    isClaimingTenant: (claim: DomainClaim) => boolean | Promise<boolean>,
  ) => {
    const claim = email ? await claimFor(email) : undefined;
    if (!claim) return {};
    return { emailVerified: claim.provider === provider && (await isClaimingTenant(claim)) };
  };

  const auth = betterAuth({
    secret: config.AUTH_SECRET,
    baseURL: config.PUBLIC_URL,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    advanced: {
      database: { generateId: 'uuid' },
      // The client's address, for rate limits and sessions, as the server
      // worked it out from who connected and TRUSTED_PROXIES (see app.ts).
      // X-Forwarded-For itself would be whatever the client chose to send.
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
    emailAndPassword: {
      enabled: true,
      // With email, nobody can sign in until they have confirmed their address.
      requireEmailVerification: Boolean(sendEmail),
      sendResetPassword: sendEmail
        ? ({ user, url }) =>
            sendEmail(
              linkEmail({
                to: user.email,
                url,
                ...emailTemplates(savedLocale(user)).resetPassword(user.name),
              }),
            )
        : undefined,
      // A reset signs out everywhere else, in case the password was stolen.
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: sendEmail && {
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: ({ user, url }) =>
        sendEmail(
          linkEmail({
            to: user.email,
            url,
            ...emailTemplates(savedLocale(user)).confirmAddress(user.name),
          }),
        ),
    },
    socialProviders: {
      // Both providers only create an account when the sign-up page asks
      // them to (`requestSignUp`); signing in with an unknown address fails.
      // An existing account is only linked when the provider says the address
      // is verified, so an address someone merely typed into their profile
      // cannot take over an account.
      microsoft: providers.microsoft && {
        ...providers.microsoft,
        // Work and school accounts only, not personal Microsoft accounts.
        tenantId: 'organizations',
        prompt: 'select_account',
        disableImplicitSignUp: true,
        requireEmailVerification: Boolean(sendEmail),
        mapProfileToUser: (profile) =>
          checkClaim('microsoft', profile.email, (claim) => claim.tenantId === profile.tid),
      },
      google: providers.google && {
        ...providers.google,
        prompt: 'select_account',
        disableImplicitSignUp: true,
        requireEmailVerification: Boolean(sendEmail),
        // `hd` is the Workspace domain of the Google account, which Google
        // only sets for Workspace accounts.
        mapProfileToUser: (profile) =>
          checkClaim(
            'google',
            profile.email,
            async (claim) =>
              profile.email_verified &&
              typeof profile.hd === 'string' &&
              (await findClaim(profile.hd))?.connectionId === claim.connectionId,
          ),
      },
    },
    user: {
      modelName: 'users',
      // The language someone chose, which the app and the emails sent to them
      // are written in. Sign-up sets it from the language the page was in.
      additionalFields: {
        locale: { type: 'string', required: false, validator: { input: localeSchema } },
      },
      // People can delete their own account. Better Auth asks for the
      // password, or for a sign-in from the last day if there is none (as
      // with Microsoft or Google), and removes the sessions and sign-in methods.
      deleteUser: {
        enabled: true,
        beforeDelete: async (user) => {
          await checkCanDeleteAccount(user.id);
        },
        afterDelete: async (user) => {
          await removeTracesOf(user.email);
          await forgetAccount(user.id);
        },
      },
    },
    session: { modelName: 'sessions' },
    account: { modelName: 'accounts' },
    verification: { modelName: 'verifications' },
    plugins: [
      organization({
        schema: {
          organization: {
            modelName: 'organisations',
            // The colour an owner or admin picks for the organisation's
            // buttons, links and highlights.
            additionalFields: { accentColor: { type: 'string', required: false } },
          },
          member: { modelName: 'members' },
          invitation: { modelName: 'invitations' },
        },
        allowUserToCreateOrganization: isOrganisationCreationOpen,
        // Only the hosted service has organisations to delete; a self-hosted
        // install is its one organisation.
        disableOrganizationDeletion: !multiTenant,
        organizationHooks: {
          beforeCreateOrganization: checkAccentColor,
          beforeUpdateOrganization: checkAccentColor,
          // A self-hosted install has the one organisation, made in the setup
          // wizard. The hosted service's are made by people who signed up.
          afterCreateOrganization: async ({ organization, user }) => {
            await announceOrganisation(organization, multiTenant ? 'sign_up' : 'setup', user.id);
          },
          // Leaving or being removed takes the person out of the organisation's teams too.
          afterRemoveMember: async ({ member }) => {
            await db
              .delete(schema.teamMembers)
              .where(
                and(
                  eq(schema.teamMembers.organizationId, member.organizationId),
                  eq(schema.teamMembers.userId, member.userId),
                ),
              );
          },
          // Sent from this hook rather than Better Auth's
          // `sendInvitationEmail`, which hides a failure to send. The
          // invitation is already saved, so if sending fails its link can
          // still be copied from the Team page.
          afterCreateInvitation: sendEmail
            ? async ({ invitation, inviter, organization }) => {
                try {
                  // Someone with an account is written to in their own language,
                  // and anyone else in the inviter's.
                  const saved = (await savedLocaleOf(invitation.email)) ?? inviter.locale;
                  await sendEmail(
                    linkEmail({
                      to: invitation.email,
                      url: `${config.PUBLIC_URL}/invitations/${invitation.id}`,
                      ...emailTemplates(saved).invitation({
                        inviter: inviter.name,
                        organisation: organization.name,
                      }),
                    }),
                  );
                } catch (error) {
                  console.error('Could not send an invitation email:', error);
                  throw new APIError('BAD_GATEWAY', {
                    message: `The invitation was created, but the email to ${invitation.email} could not be sent. Copy its link and share it yourself.`,
                  });
                }
              }
            : undefined,
        },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const { email, invitationId } = (ctx.body ?? {}) as Record<string, unknown>;
        // At a claimed domain, passwords are not used at all. (Any password
        // set before the domain was claimed stops working too.)
        if (
          (ctx.path === '/sign-in/email' || ctx.path === '/sign-up/email') &&
          typeof email === 'string'
        ) {
          const claim = await claimFor(email);
          if (claim) {
            const name = signInProviderNames[claim.provider];
            throw new APIError('FORBIDDEN', {
              message: `Addresses at ${domainOf(email)} sign in with ${name}. Choose Continue with ${name}.`,
            });
          }
        }
        // The very first account needs the setup code from the server's log.
        // This is the only way in on an empty install, so the plain sign-up
        // API cannot be used to skip the wizard.
        if (ctx.path === '/sign-up/email' && setup && (await setup.isOpen())) {
          const { setupCode } = (ctx.body ?? {}) as Record<string, unknown>;
          const result = await setup.check(setupCode);
          if (result === 'locked') {
            throw new APIError('TOO_MANY_REQUESTS', {
              message: 'Too many wrong setup codes. Wait a few minutes, or restart the server to get a new one.',
            });
          }
          if (result === 'wrong') {
            throw new APIError('FORBIDDEN', {
              message: 'That setup code is not right. Check the server log for the current one.',
            });
          }
          // Here the only account is the operator's, who must be able to change the instance's settings.
          if (multiTenant && !(typeof email === 'string' && isListedAdmin(email))) {
            throw new APIError('FORBIDDEN', {
              message:
                'The first account must use an address listed in INSTANCE_ADMIN_EMAILS, so that it can set up the instance.',
            });
          }
          return;
        }
        // Once sign-up is closed, an account can only be created by presenting
        // the id of a pending invitation addressed to the same email.
        // Requiring the id (not just a matching email) stops someone who
        // merely knows an invited address from registering it first.
        if (ctx.path !== '/sign-up/email' || (await isSignUpOpen())) return;
        const invitation =
          typeof invitationId === 'string' ? await findPendingInvitation(invitationId) : undefined;
        if (
          !invitation ||
          typeof email !== 'string' ||
          invitation.email.toLowerCase() !== email.toLowerCase()
        ) {
          throw new APIError('FORBIDDEN', { message: 'Sign-up is by invitation only.' });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            // Until the first account exists, only the setup code opens
            // sign-up, and that is checked where the sign-up is made (above).
            // Signing up with Microsoft or Google has no code to check.
            if (ctx?.path !== '/sign-up/email' && setup && (await setup.isOpen())) {
              throw new APIError('FORBIDDEN', {
                code: 'signup_disabled',
                message: 'Set up this install with the setup code before anyone signs in.',
              });
            }
            // At a claimed domain, only people who have been invited can
            // create an account, and only by signing in with the claiming
            // tenant or Workspace (which `checkClaim` marks as verified).
            // Elsewhere, signing up with Microsoft or Google follows the same
            // rule as with a password. (Email sign-up is checked above, where
            // the invitation id is to hand.)
            const claim = await claimFor(user.email);
            if (claim) {
              if (
                ctx?.params?.id === claim.provider &&
                user.emailVerified &&
                (await isInvited(user.email))
              ) {
                return;
              }
            } else if (ctx?.path === '/sign-up/email' || (await isSignUpOpen())) {
              return;
            }
            // The code sends the browser back to the sign-in page with the
            // same error as signing in with an unknown address.
            throw new APIError('FORBIDDEN', {
              code: 'signup_disabled',
              message: 'Sign-up is by invitation only.',
            });
          },
          // The instance webhooks hear of a new account now, unless its
          // address still has to be confirmed: then they hear once it is.
          after: async (user, ctx) => {
            if (!sendEmail || user.emailVerified) await announceSignUp(user, { provider: signUpProvider(ctx) });
          },
        },
        update: {
          // Confirming an address, by its link or by signing in with a
          // provider that vouches for it. Announcing is once only, so the
          // other changes to a confirmed account pass by.
          after: async (user) => {
            if (sendEmail && user.emailVerified) await announceSignUp(user, { provider: undefined });
          },
        },
      },
      session: {
        create: {
          // Start each new session in one of the user's organisations.
          before: async (session) => {
            const [membership] = await db
              .select({ organizationId: schema.members.organizationId })
              .from(schema.members)
              .where(eq(schema.members.userId, session.userId))
              .orderBy(asc(schema.members.createdAt))
              .limit(1);
            return {
              data: { ...session, activeOrganizationId: membership?.organizationId ?? null },
            };
          },
        },
      },
    },
  });

  return Object.assign(auth, {
    isSignUpOpen,
    isOrganisationCreationOpen,
    /** Whether this is the hosted service, with many organisations, rather than a self-hosted install. */
    multiTenant,
    /** The setup code check, while this is the instance's own auth (see `setupGate`). */
    setup,
    sendsEmail: Boolean(sendEmail),
    /** The providers people can sign in with, besides a password. */
    signInProviders: SIGN_IN_PROVIDERS.filter((id) => providers[id]),
    /** The apps registered with those providers. */
    providerApps: providers,
    /** How someone with this address signs in: with a provider, or with a password. */
    signInMethod: async (email: string): Promise<SignInMethod> => ({
      provider: (await claimFor(email))?.provider ?? null,
    }),
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Better Auth is given its email and sign-in providers once, when it is
 * created. So the instance's own auth is created again, from the instance's
 * settings as they are then, the next time it is used after an administrator
 * has changed them. Signed-in sessions are kept in the database, so they carry over.
 */
export const createLiveAuth = (multiTenant: boolean, setup?: SetupGate) =>
  followSettings(() =>
    createAuth({ multiTenant, sendEmail: recordEmailOutcome(createSendEmail()), providers: signInProviderApps(), setup }),
  );

export const auth = createLiveAuth(config.MULTI_TENANT, setupGate);
