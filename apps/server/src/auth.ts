import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { genericOAuth, haveIBeenPwned, organization } from 'better-auth/plugins';
import {
  accentColorSchema,
  localeSchema,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SIGN_IN_PROVIDERS,
  signInProviderNames,
  type SignInMethod,
  type SignInProvider,
  type SsoProvider,
} from '@openscrum/shared';
import { and, asc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from './config.ts';
import {
  externalQuotaConfigFrom,
  memberQuotaProblem,
  notifyOrganisationDeleted,
  type ExternalQuotaConfig,
  type QuotaEventsFetch,
} from './org-quotas.ts';
import { recordAuditEvent } from './audit-log.ts';
import { db } from './db/client.ts';
import * as schema from './db/schema.ts';
import { recordEmailOutcome } from './operator-dashboard.ts';
import { createSendEmail, linkEmail, savedLocaleOf, type SendEmail } from './email.ts';
import { emailTemplates } from './emails/index.ts';
import {
  followSettings,
  isListedAdmin,
  oidcProviderConfig,
  passwordSignInDisabled,
  signInProviderApps,
} from './instance-settings.ts';
import { announceOrganisation, announceSignUp, forgetAccount } from './instance-webhooks.ts';
import {
  countOne,
  giveBack,
  limitsFor,
  signInFailed,
  signInSucceeded,
  signInWait,
  waitFor,
  type LimitSettings,
  type Rule,
} from './rate-limits.ts';
import { setupGate, type SetupGate } from './setup.ts';
import { CLIENT_ADDRESS_HEADER } from './trusted-proxies.ts';
import { domainOf, findClaim, type DomainClaim } from './sign-in/claims.ts';
import { ensureOrgKey, invalidateOrgKey } from './org-crypto.ts';
import {
  buildOidcGenericOAuthConfig,
  isOidcDomainAllowed,
  OIDC_PROVIDER_ID,
  type OidcProviderConfig,
} from './sign-in/oidc.ts';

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
  if (ctx?.path === '/sign-up/email') return 'password' as const;
  const named = [
    (ctx?.params as Record<string, unknown> | undefined)?.id,
    (ctx?.body as Record<string, unknown> | undefined)?.provider,
  ];
  if (named.includes(OIDC_PROVIDER_ID)) return OIDC_PROVIDER_ID;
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
async function checkCanDeleteAccount(
  userId: string,
  externalQuota: ExternalQuotaConfig | null,
  quotaEventsFetch?: QuotaEventsFetch,
) {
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
    for (const orgId of alone) {
      await notifyOrganisationDeleted(orgId, externalQuota, quotaEventsFetch);
    }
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

/**
 * Better Auth's form of the 429 for a limit (see rate-limits.ts): the message,
 * a `code` the web app shows in the person's language, and Retry-After.
 */
const limitReached = (rule: Rule, retryAfter: number, code: string) =>
  new APIError(
    'TOO_MANY_REQUESTS',
    { message: `${rule.message} ${waitFor(retryAfter)}`, code, retryAfter },
    { 'Retry-After': String(retryAfter) },
  );

/** One of Better Auth's own rate limits, for `rateLimit.customRules`; false when there is none. */
const betterAuthRule = (rule: Rule) => rule.max > 0 && { window: rule.windowSeconds, max: rule.max };

/** What someone choosing a password that has been in a data breach is told. */
export const PASSWORD_BREACHED =
  'This password has appeared in a data breach, so it is among the first that attackers try. Choose a different one.';

/**
 * Whether a new password is checked against the passwords in known data
 * breaches: PASSWORD_BREACH_CHECK, on or off (true/false, yes/no, 1/0 too),
 * and when it is not set, whenever NODE_ENV is production, as it is in the
 * Docker image. Read once, when the server starts, so a mistake stops it at once.
 */
const breachCheckSetting = (() => {
  const value = process.env.PASSWORD_BREACH_CHECK?.trim().toLowerCase();
  if (!value) return process.env.NODE_ENV === 'production';
  if (['true', 'on', 'yes', '1'].includes(value)) return true;
  if (['false', 'off', 'no', '0'].includes(value)) return false;
  throw new Error(`PASSWORD_BREACH_CHECK must be on or off, not "${value}".`);
})();

export function createAuth({
  multiTenant,
  inviteOnly = false,
  sendEmail,
  providers = {},
  oidc,
  disablePasswordSignIn = false,
  setup,
  limits: limitSettings,
  breachCheck = breachCheckSetting,
  externalQuota,
  quotaEventsFetch,
}: {
  multiTenant: boolean;
  /** When true on a multi-tenant instance, new accounts require a pending invitation. */
  inviteOnly?: boolean;
  /** How to send email. Without it, addresses are not verified and passwords cannot be reset. */
  sendEmail?: SendEmail;
  /** The apps for signing in with Microsoft or Google. Each provider is offered only if given. */
  providers?: Partial<Record<SignInProvider, ProviderApp>>;
  /** Optional generic OpenID Connect (OIDC) provider configured for this instance. */
  oidc?: OidcProviderConfig;
  /** Disables email/password sign-in once at least one SSO provider is configured. */
  disablePasswordSignIn?: boolean;
  /** Asks for the setup code before the very first account is created. Without it, no code is needed. */
  setup?: SetupGate;
  /** Limits to use instead of the environment's (see rate-limits.ts), as tests do. */
  limits?: LimitSettings;
  /** Whether new passwords are checked against data breaches, instead of PASSWORD_BREACH_CHECK. */
  breachCheck?: boolean;
  /** Optional external quota/portal configuration (MULTI_TENANT=true only). */
  externalQuota?: ExternalQuotaConfig | null;
  /** Optional fetch override for external quota lifecycle notifications in tests. */
  quotaEventsFetch?: QuotaEventsFetch;
}) {
  const effectiveExternalQuota =
    externalQuota !== undefined
      ? multiTenant
        ? externalQuota
        : null
      : multiTenant
        ? externalQuotaConfigFrom(config)
        : null;
  const limits = limitsFor(multiTenant, limitSettings);
  // Stash hook metadata between Better Auth's organizationHooks (which know the
  // affected member and previous role) and `hooks.after` (which knows the acting
  // session user), keyed by `${organizationId}:${memberId}`.
  const pendingRoleUpdates = new Map<
    string,
    { previousRole: string; memberName: string; memberEmail: string }
  >();
  const pendingRemovals = new Map<
    string,
    { role: string; memberName: string; memberEmail: string }
  >();
  const ssoProviders: SsoProvider[] = oidc
    ? [{ id: oidc.id, protocol: oidc.protocol, name: oidc.name }]
    : [];
  const hasAnySsoProvider =
    SIGN_IN_PROVIDERS.some((id) => Boolean(providers[id])) || ssoProviders.length > 0;
  if (disablePasswordSignIn && !hasAnySsoProvider) {
    console.warn(
      'DISABLE_PASSWORD_SIGN_IN is true, but no sign-in provider is configured; keeping email and password sign-in enabled to prevent lockout.',
    );
  }
  const passwordSignInEnabled = !(disablePasswordSignIn && hasAnySsoProvider);

  /**
   * Counts an invitation about to be sent against the daily caps of the person
   * sending it and of their organisation, refusing it if either is reached.
   * Sends are counted, not pending invitations, so cancelling one does not
   * give it back.
   */
  const countInvitation = async (inviterId: string, organizationId: string) => {
    const caps = [
      { rule: limits.invitationsPerOrganisation, subject: organizationId, code: 'ORGANISATION_INVITATIONS_PER_DAY' },
      { rule: limits.invitationsPerUser, subject: inviterId, code: 'INVITATIONS_PER_DAY' },
    ].filter(({ rule }) => rule.max > 0);
    // Counted first and checked after, in one statement each, so that
    // invitations sent at the same moment cannot all slip under a cap. One
    // that is refused gives back what it counted, so it uses up neither cap.
    const counted: typeof caps = [];
    for (const cap of caps) {
      const { count, retryAfter } = await countOne(cap.rule, cap.subject);
      counted.push(cap);
      if (count > cap.rule.max) {
        for (const { rule, subject } of counted) await giveBack(rule, subject);
        throw limitReached(cap.rule, retryAfter, cap.code);
      }
    }
  };

  /** Counts an organisation about to be created against its creator's daily cap. */
  const countOrganisation = async (userId: string) => {
    const rule = limits.organisationsPerUser;
    if (rule.max === 0) return;
    const { count, retryAfter } = await countOne(rule, userId);
    if (count > rule.max) throw limitReached(rule, retryAfter, 'ORGANISATIONS_PER_DAY');
  };

  /** Whether anyone may create an account without an invitation. */
  const isSignUpOpen = async () =>
    (multiTenant && !inviteOnly) || (await db.$count(schema.users)) === 0;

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
    // Better Auth's limits per address on its own routes, kept in the database
    // (the rate_limits table) so that they are shared by every instance and
    // last through a deploy. Its defaults stay for the rest: 3 tries in 10
    // seconds to sign up or change a password or email, 3 a minute to ask for
    // a reset or a confirmation email, and 100 in 10 seconds for anything else.
    rateLimit: {
      enabled: limits.rateLimits,
      storage: 'database',
      modelName: 'rateLimits',
      customRules: {
        '/sign-in/email': betterAuthRule(limits.signIn),
        '/organization/invite-member': betterAuthRule(limits.invitationRequests),
        // Asked on every page; the limit per address on every request covers it.
        '/get-session': false,
      },
    },
    emailAndPassword: {
      enabled: true,
      // When someone signs up, resets their password or changes it. Signing
      // in only checks the longest, so a shorter password chosen before still works.
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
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
      // Enforces OIDC domain restrictions, claimed-domain priority, and verified
      // email requirements across sign-in, account linking, and account creation.
      validateUserInfo: async ({ user, source }) => {
        if (source.method === 'oauth' && source.oauth?.providerId === OIDC_PROVIDER_ID && oidc) {
          const email = user.email;
          if (!email) {
            return {
              error: 'email_not_found',
              errorDescription: 'The provider did not return an email address.',
            };
          }
          const claim = await claimFor(email);
          if (claim) {
            return {
              error: 'domain_not_allowed',
              errorDescription: `Addresses at ${domainOf(email)} sign in with ${signInProviderNames[claim.provider]}.`,
            };
          }
          if (!isOidcDomainAllowed(email, oidc.allowedDomains)) {
            return {
              error: 'domain_not_allowed',
              errorDescription: `Signing in with ${oidc.name} is not allowed for ${domainOf(email)}.`,
            };
          }
          if (!user.emailVerified) {
            return {
              error: 'email_not_verified',
              errorDescription: 'Your identity provider has not verified this email address.',
            };
          }
        }
      },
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
          await checkCanDeleteAccount(user.id, effectiveExternalQuota, quotaEventsFetch);
        },
        afterDelete: async (user) => {
          await removeTracesOf(user.email);
          await forgetAccount(user.id);
        },
      },
    },
    session: { modelName: 'sessions' },
    account: {
      modelName: 'accounts',
      // On a self-hosted install without email, existing password accounts have
      // no way to verify their address in OpenSCRUM; once SSO is configured
      // (and the IdP verifies the address), allow linking to those accounts so
      // administrators do not lock themselves out when disabling passwords.
      ...(!multiTenant && !sendEmail && {
        accountLinking: { requireLocalEmailVerified: false },
      }),
    },
    verification: { modelName: 'verifications' },
    plugins: [
      // Always included as a fixed tuple element (empty when OIDC is unset) so
      // Better Auth keeps inferring plugin fields such as activeOrganizationId.
      genericOAuth({
        config: oidc ? [buildOidcGenericOAuthConfig(oidc, { requireEmailVerification: Boolean(sendEmail) })] : [],
      }),
      // A new password (signing up, resetting or changing it) must not be one
      // known from a data breach. Only the first 5 characters of its SHA-1
      // hash go to Have I Been Pwned, which answers with every breached
      // password whose hash starts with them, padded so that how many does
      // not give it away either; the match is made here. If the service
      // cannot be reached, the password is refused with a message to try
      // again later, so an install without the internet turns this off.
      haveIBeenPwned({ enabled: breachCheck, customPasswordCompromisedMessage: PASSWORD_BREACHED }),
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
          beforeCreateOrganization: async (data) => {
            await checkAccentColor(data);
            await countOrganisation(data.user.id);
          },
          beforeUpdateOrganization: checkAccentColor,
          // Once Better Auth has checked everything else, just before the
          // invitation is made and its email sent.
          beforeCreateInvitation: async ({ inviter, organization }) => {
            const memberProblem = await memberQuotaProblem(
              organization.id,
              limits.membersPerOrganisation,
              1,
            );
            if (memberProblem) {
              throw new APIError('CONFLICT', { code: 'MEMBER_LIMIT_REACHED', message: memberProblem });
            }
            await countInvitation(inviter.id, organization.id);
          },
          beforeDeleteOrganization: async ({ organization }) => {
            await notifyOrganisationDeleted(organization.id, effectiveExternalQuota, quotaEventsFetch);
          },
          // A self-hosted install has the one organisation, made in the setup
          // wizard. The hosted service's are made by people who signed up.
          afterCreateOrganization: async ({ organization, user }) => {
            await ensureOrgKey(organization.id);
            await announceOrganisation(organization, multiTenant ? 'sign_up' : 'setup', user.id);
          },
          afterDeleteOrganization: async ({ organization }) => {
            invalidateOrgKey(organization.id);
          },
          // Leaving or being removed takes the person out of the organisation's teams too.
          afterRemoveMember: async ({ member, user }) => {
            pendingRemovals.set(`${member.organizationId}:${member.id}`, {
              role: member.role,
              memberName: user.name,
              memberEmail: user.email,
            });
            await db
              .delete(schema.teamMembers)
              .where(
                and(
                  eq(schema.teamMembers.organizationId, member.organizationId),
                  eq(schema.teamMembers.userId, member.userId),
                ),
              );
          },
          afterUpdateMemberRole: async ({ member, previousRole, user }) => {
            pendingRoleUpdates.set(`${member.organizationId}:${member.id}`, {
              previousRole,
              memberName: user.name,
              memberEmail: user.email,
            });
          },
          afterCancelInvitation: async ({ invitation, cancelledBy, organization }) => {
            await recordAuditEvent({
              organizationId: organization.id,
              actor: { id: cancelledBy.id, name: cancelledBy.name, email: cancelledBy.email },
              action: 'member.invitation_cancelled',
              targetType: 'invitation',
              targetId: invitation.id,
              metadata: {
                email: invitation.email,
                role: invitation.role ?? 'member',
              },
            });
          },
          // Sent from this hook rather than Better Auth's
          // `sendInvitationEmail`, which hides a failure to send. The
          // invitation is already saved, so if sending fails its link can
          // still be copied from the Team page.
          afterCreateInvitation: async ({ invitation, inviter, organization }) => {
            await recordAuditEvent({
              organizationId: organization.id,
              actor: { id: inviter.id, name: inviter.name, email: inviter.email },
              action: 'member.invited',
              targetType: 'invitation',
              targetId: invitation.id,
              metadata: {
                email: invitation.email,
                role: invitation.role ?? 'member',
              },
            });
            if (!sendEmail) return;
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
          },
        },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const { email, invitationId } = (ctx.body ?? {}) as Record<string, unknown>;
        // When an instance administrator disables email/password sign-in (with
        // at least one SSO provider active), block password authentication and
        // sign-up endpoints — while keeping initial first-run setup open.
        if (
          !passwordSignInEnabled &&
          (ctx.path === '/sign-in/email' ||
            ctx.path === '/sign-up/email' ||
            ctx.path === '/request-password-reset' ||
            ctx.path === '/forget-password')
        ) {
          const isInitialSetup =
            ctx.path === '/sign-up/email' && Boolean(setup) && (await setup!.isOpen());
          if (!isInitialSetup) {
            throw new APIError('FORBIDDEN', {
              code: 'PASSWORD_SIGN_IN_DISABLED',
              message:
                'Email and password sign-in is disabled on this instance. Sign in with single sign-on instead.',
            });
          }
        }
        // After too many failed sign-ins for one address, from anywhere, the
        // next has to wait, however right its password (see rate-limits.ts).
        if (ctx.path === '/sign-in/email' && typeof email === 'string' && limits.signInFailures.max > 0) {
          const wait = await signInWait(email);
          if (wait > 0) throw limitReached(limits.signInFailures, wait, 'SIGN_IN_FAILURES');
        }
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
      // Counts a wrong password against the address it was for, and forgets
      // the count once someone signs in with the right one. Also records
      // member-removal and role-change audit events with the true acting user.
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        const resolveActor = async () => {
          const direct = ctx.context.session?.user;
          if (direct) return { id: direct.id, name: direct.name, email: direct.email };
          if (!ctx.headers) return null;
          const session = await auth.api.getSession({ headers: ctx.headers }).catch(() => null);
          return session?.user
            ? { id: session.user.id, name: session.user.name, email: session.user.email }
            : null;
        };
        if (ctx.path === '/organization/remove-member' && !isAPIError(returned) && returned && typeof returned === 'object') {
          const removed = (returned as { member?: { id?: string; organizationId?: string; role?: string } }).member;
          if (removed?.id && removed.organizationId) {
            const key = `${removed.organizationId}:${removed.id}`;
            const details = pendingRemovals.get(key);
            pendingRemovals.delete(key);
            const actor = await resolveActor();
            await recordAuditEvent({
              organizationId: removed.organizationId,
              actor,
              action: 'member.removed',
              targetType: 'member',
              targetId: removed.id,
              metadata: {
                role: details?.role ?? removed.role ?? null,
                ...(details?.memberName ? { memberName: details.memberName } : {}),
                ...(details?.memberEmail ? { memberEmail: details.memberEmail } : {}),
              },
            });
          }
          return;
        }
        if (ctx.path === '/organization/update-member-role' && !isAPIError(returned) && returned && typeof returned === 'object') {
          const updated = returned as { id?: string; organizationId?: string; role?: string };
          if (updated.id && updated.organizationId && typeof updated.role === 'string') {
            const key = `${updated.organizationId}:${updated.id}`;
            const details = pendingRoleUpdates.get(key);
            pendingRoleUpdates.delete(key);
            const previousRole = details?.previousRole ?? null;
            const newRole = updated.role;
            const actor = await resolveActor();
            const isOwnershipTransfer = newRole === 'owner' && previousRole !== 'owner';
            await recordAuditEvent({
              organizationId: updated.organizationId,
              actor,
              action: isOwnershipTransfer ? 'ownership.transferred' : 'member.role_changed',
              targetType: 'member',
              targetId: updated.id,
              metadata: {
                previousRole,
                newRole,
                ...(details?.memberName ? { memberName: details.memberName } : {}),
                ...(details?.memberEmail ? { memberEmail: details.memberEmail } : {}),
              },
            });
          }
          return;
        }
        const { email } = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path !== '/sign-in/email' || typeof email !== 'string' || limits.signInFailures.max === 0) {
          return;
        }
        if (!isAPIError(returned)) await signInSucceeded(limits.signInFailures, email);
        else if (returned.statusCode === 401) await signInFailed(limits.signInFailures, email);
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
            } else if (ctx?.params?.id === OIDC_PROVIDER_ID && oidc) {
              // Generic OIDC automatically provisions an account when the
              // identity provider verifies the email address and its domain is
              // permitted (on self-hosted installs, or whenever sign-up is open
              // or the address has a pending invitation).
              if (
                user.emailVerified &&
                isOidcDomainAllowed(user.email, oidc.allowedDomains) &&
                (!multiTenant || (await isSignUpOpen()) || (await isInvited(user.email)))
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
    /** The limits the app runs with (see rate-limits.ts). */
    limits,
    /** The setup code check, while this is the instance's own auth (see `setupGate`). */
    setup,
    /** Optional external quota/portal configuration when configured on a hosted instance. */
    externalQuota: effectiveExternalQuota,
    sendsEmail: Boolean(sendEmail),
    /** The providers people can sign in with, besides a password. */
    signInProviders: SIGN_IN_PROVIDERS.filter((id) => providers[id]),
    /** Custom single sign-on providers (OIDC, and SAML 2.0 in future) offered by this instance. */
    ssoProviders,
    /** Whether email and password sign-in is enabled on this instance. */
    passwordSignInEnabled,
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
    createAuth({
      multiTenant,
      inviteOnly: config.INVITE_ONLY,
      sendEmail: recordEmailOutcome(createSendEmail()),
      providers: signInProviderApps(),
      oidc: oidcProviderConfig(),
      disablePasswordSignIn: passwordSignInDisabled(),
      setup,
    }),
  );

export const auth = createLiveAuth(config.MULTI_TENANT, setupGate);
