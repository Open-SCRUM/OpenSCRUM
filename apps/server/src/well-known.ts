import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';

const REPOSITORY = 'https://github.com/Open-SCRUM/OpenSCRUM';

/**
 * Where the source of what this instance runs can be had, which the AGPL says
 * the people using it must be offered. Someone running a changed copy sets
 * SOURCE_URL to theirs.
 */
export const { SOURCE_URL: sourceUrl } = z
  .object({ SOURCE_URL: z.url({ protocol: /^https?$/ }) })
  // Empty, as Docker Compose passes it on, means unset.
  .parse({ SOURCE_URL: process.env.SOURCE_URL || REPOSITORY });

/** How to report a security problem, as RFC 9116 describes it. */
export async function wellKnownRoutes(app: FastifyInstance) {
  app.get('/.well-known/security.txt', async (_request, reply) => {
    // The RFC asks for less than a year ahead. Counted from each request, so
    // that a server left running never hands out an expired file.
    const expires = new Date(Date.now() + 364 * 24 * 60 * 60 * 1000);
    return reply.type('text/plain; charset=utf-8').send(
      [
        'Contact: mailto:support@open-scrum.com',
        `Expires: ${expires.toISOString()}`,
        `Policy: ${REPOSITORY}/blob/main/SECURITY.md`,
        'Preferred-Languages: en',
        `Canonical: ${new URL('/.well-known/security.txt', config.PUBLIC_URL).href}`,
        '',
      ].join('\n'),
    );
  });
}
