import { eq } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { signInConnections, signInDomains } from '../db/schema.ts';

/** The domain of an email address, in lower case. */
export const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** The connection that claims a domain, and so how people there sign in. */
export async function findClaim(domain: string) {
  const [claim] = await db
    .select({
      connectionId: signInConnections.id,
      organizationId: signInConnections.organizationId,
      provider: signInConnections.provider,
      tenantId: signInConnections.tenantId,
    })
    .from(signInDomains)
    .innerJoin(signInConnections, eq(signInConnections.id, signInDomains.connectionId))
    .where(eq(signInDomains.domain, domain.toLowerCase()));
  return claim;
}

export type DomainClaim = NonNullable<Awaited<ReturnType<typeof findClaim>>>;
