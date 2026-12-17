import type { SignInProvider, SsoProvider } from '@openscrum/shared';
import { useEffect, useState } from 'react';
import { api } from './api.ts';

type Instance = {
  /** Whether an account can be created without an invitation. */
  signUpOpen: boolean;
  /** Whether a new organisation can be created. */
  organisationCreationOpen: boolean;
  /** Whether addresses are verified by email and forgotten passwords can be reset. */
  sendsEmail: boolean;
  /** The providers people can sign in with, besides a password. */
  signInProviders: SignInProvider[];
  /** Custom single sign-on providers (OIDC, and SAML 2.0 in future) offered by this instance. */
  ssoProviders: SsoProvider[];
  /** Whether email and password sign-in is enabled on this instance. */
  passwordSignInEnabled: boolean;
  /** The service's terms and privacy policy, set together. Absent on an install without them. */
  termsUrl?: string;
  privacyUrl?: string;
  /** The address people can write to for support, when there is one. */
  supportEmail?: string;
  /** True when an external plan/billing portal URL is configured on this instance. */
  billingPortalEnabled?: boolean;
  /** Where the source code of what this instance runs can be had. */
  sourceUrl: string;
};

/** What this OpenSCRUM instance allows. Undefined while loading. */
export function useInstance() {
  const [instance, setInstance] = useState<Instance>();
  useEffect(() => {
    fetch('/api/instance')
      .then((response) => response.json())
      .then(setInstance);
  }, []);
  return instance;
}

/** Whether the signed-in person may change the instance's settings. False until known. */
export function useInstanceAdmin() {
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    api<{ admin: boolean }>('GET', '/api/instance/admin').then(
      (result) => setAdmin(result.admin),
      () => setAdmin(false),
    );
  }, []);
  return admin;
}
