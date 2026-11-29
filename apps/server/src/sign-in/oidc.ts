import type { SsoProvider } from '@openscrum/shared';
import type { GenericOAuthConfig } from 'better-auth/plugins';

// Generic OpenID Connect (OIDC) provider configuration and Better Auth
// integration. Kept separate from the Microsoft/Google directory connections
// (and typed around SsoProvider) so SAML 2.0 can plug into the same
// instance-level SSO abstraction later.

export const OIDC_PROVIDER_ID = 'oidc' as const;
export const DEFAULT_OIDC_DISPLAY_NAME = 'SSO';
export const DEFAULT_OIDC_SCOPES = ['openid', 'email', 'profile'] as const;

const WELL_KNOWN_SUFFIX = '/.well-known/openid-configuration';
const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Resolved OIDC configuration ready for Better Auth's genericOAuth plugin. */
export type OidcProviderConfig = SsoProvider & {
  id: typeof OIDC_PROVIDER_ID;
  protocol: 'oidc';
  /** The issuer or discovery address as entered. */
  issuerUrl: string;
  /** The OpenID Connect discovery document URL (`/.well-known/openid-configuration`). */
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  /** Lowercase email domains allowed to sign in with this provider; empty means any domain. */
  allowedDomains: string[];
};

/** Turns an issuer URL or full discovery URL into the `/.well-known/openid-configuration` URL. */
export function normalizeDiscoveryUrl(issuerOrDiscoveryUrl: string): string {
  const parsed = new URL(issuerOrDiscoveryUrl.trim());
  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = trimmedPath.endsWith(WELL_KNOWN_SUFFIX)
    ? trimmedPath
    : `${trimmedPath}${WELL_KNOWN_SUFFIX}`;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

/** What is wrong with an OIDC issuer or discovery URL, or undefined if it is valid. */
export function validateOidcIssuerUrl(raw: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return 'The OIDC issuer URL must be a valid https:// address, such as https://idp.example.com/realms/acme.';
  }
  const isLocalHttp = parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return 'The OIDC issuer URL must use https:// (or http://localhost for local testing).';
  }
  return undefined;
}

/** Parses space- or comma-separated OIDC scopes, always ensuring `openid` is included. */
export function parseOidcScopes(raw: string | undefined): string[] {
  const entries = (raw ?? '')
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  const scopes = entries.length > 0 ? entries : [...DEFAULT_OIDC_SCOPES];
  const unique = [...new Set(scopes)];
  if (!unique.includes('openid')) unique.unshift('openid');
  return unique;
}

/** Parses a comma- or whitespace-separated list of email domains, reporting any invalid entries. */
export function parseAllowedDomains(raw: string | undefined): { domains: string[]; invalid: string[] } {
  const entries = (raw ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const entry of new Set(entries)) {
    if (DOMAIN_PATTERN.test(entry)) domains.push(entry);
    else invalid.push(entry);
  }
  return { domains, invalid };
}

/** Whether `email` is permitted by the configured `allowedDomains` allowlist (empty allows all). */
export function isOidcDomainAllowed(email: string, allowedDomains: readonly string[]): boolean {
  if (allowedDomains.length === 0) return true;
  const at = email.lastIndexOf('@');
  if (at === -1) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return allowedDomains.includes(domain);
}

/** The callback URL to register with an OIDC provider for this instance's PUBLIC_URL. */
export const oidcRedirectUri = (publicUrl: string) =>
  `${publicUrl.replace(/\/+$/, '')}/api/auth/callback/${OIDC_PROVIDER_ID}`;

/**
 * Builds the Better Auth `genericOAuth` provider entry for an OIDC provider.
 * Uses OpenID discovery + JWKS ID-token verification + PKCE, and maps standard
 * OIDC name claims (`name`, `given_name`/`family_name`, `preferred_username`)
 * with an email local-part fallback so accounts always have a display name.
 */
export function buildOidcGenericOAuthConfig(
  oidc: OidcProviderConfig,
  { requireEmailVerification = false }: { requireEmailVerification?: boolean } = {},
): GenericOAuthConfig<typeof OIDC_PROVIDER_ID> {
  return {
    providerId: OIDC_PROVIDER_ID,
    name: oidc.name,
    discoveryUrl: oidc.discoveryUrl,
    requireIdTokenVerification: true,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    scopes: oidc.scopes,
    pkce: true,
    // Allows automatic account creation or linking for verified OIDC identities
    // (subject to `validateUserInfo` and `databaseHooks.user.create.before`).
    disableImplicitSignUp: false,
    requireEmailVerification,
    mapProfileToUser: (profile) => {
      const email = typeof profile.email === 'string' ? profile.email.trim() : undefined;
      const given = typeof profile.given_name === 'string' ? profile.given_name.trim() : '';
      const family = typeof profile.family_name === 'string' ? profile.family_name.trim() : '';
      const fullName = [given, family].filter(Boolean).join(' ');
      const preferred =
        typeof profile.preferred_username === 'string' ? profile.preferred_username.trim() : '';
      const name =
        (typeof profile.name === 'string' && profile.name.trim()) ||
        fullName ||
        preferred ||
        (email ? email.split('@')[0]! : undefined);
      return {
        ...(email && { email }),
        ...(name && { name }),
      };
    },
  };
}
