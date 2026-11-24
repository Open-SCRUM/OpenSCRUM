import {
  inferAdditionalFields,
  inferOrgAdditionalFields,
  organizationClient,
} from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

export const authClient = createAuthClient({
  plugins: [
    // Mirrors the extra user field declared in the server's auth.ts: the language they chose.
    inferAdditionalFields({ user: { locale: { type: 'string', required: false } } }),
    organizationClient({
      // Mirrors the extra organisation field declared in the server's auth.ts.
      schema: inferOrgAdditionalFields({
        organization: { additionalFields: { accentColor: { type: 'string', required: false } } },
      }),
    }),
  ],
});
