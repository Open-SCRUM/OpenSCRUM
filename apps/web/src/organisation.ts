import { createContext, useContext } from 'react';
import type { authClient } from './auth-client.ts';

type Organisation = NonNullable<ReturnType<typeof authClient.useActiveOrganization>['data']>;
type Session = NonNullable<ReturnType<typeof authClient.useSession>['data']>;

/** What every page inside the app knows about who is signed in and where. */
export type OrganisationContextValue = {
  user: Session['user'];
  organisation: Organisation;
  /** The user's role in the organisation: 'owner', 'admin' or 'member'. */
  role: string;
  /** Whether the user is an owner or admin. */
  canManage: boolean;
  /** Reloads the organisation after a change to its members, invitations or settings. */
  refresh: () => Promise<unknown>;
};

export const OrganisationContext = createContext<OrganisationContextValue | null>(null);

/** The signed-in user and their organisation. Only for pages rendered inside AppShell. */
export function useOrganisation() {
  const value = useContext(OrganisationContext);
  if (!value) throw new Error('useOrganisation must be used inside AppShell');
  return value;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    // The first letter or digit of each word, so "Priya (guest)" is PG, not P(.
    .map((part) => part.match(/[\p{L}\p{N}]/u)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
