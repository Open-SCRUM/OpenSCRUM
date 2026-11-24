import type { DirectoryPerson } from '@openscrum/shared';

/** A Microsoft Entra tenant or Google Workspace, as read by one of its people. */
export type Tenant = {
  /** The Entra tenant ID, or the Google Workspace customer ID. */
  tenantId: string;
  /** Its name, for display. */
  label: string;
  /** The domains it has verified with the provider, in lower case. */
  domains: string[];
  /** Whether the person who signed in is an administrator of it. */
  isAdmin: boolean;
  /**
   * When importing: its active people (not guests) who have an email address.
   * Only read for an administrator.
   */
  people?: DirectoryPerson[];
};

/**
 * Why an administrator is sent to the provider: to connect the tenant, or to
 * import people from it, which needs access to read everyone in it.
 */
export type Purpose = 'connect' | 'import';

/**
 * Reads a tenant's details by sending one of its administrators to sign in
 * with the provider and allow OpenSCRUM to read the directory.
 */
export type Directory = {
  /** Where to send them, and the PKCE verifier to keep until they come back. */
  start(options: {
    state: string;
    redirectUri: string;
    purpose: Purpose;
  }): Promise<{ url: string; codeVerifier: string }>;
  /** Finishes the sign-in with the code they came back with, and reads the tenant. */
  readTenant(options: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    purpose: Purpose;
  }): Promise<Tenant>;
};
