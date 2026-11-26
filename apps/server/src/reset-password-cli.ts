// Prints a one-time link to choose a new password for the account with this
// address, for when nobody can sign in to make one in the app (see
// password-reset-links.ts): `pnpm --filter @openscrum/server reset-password <email>`,
// `node apps/server/src/reset-password-cli.ts <email>`, or in the Docker image
// `docker compose exec app node apps/server/src/reset-password-cli.ts <email>`.
// The link works once, for an hour, and stops the account's other reset links
// from working. It exits 0 once it has printed the link and 1, saying why,
// otherwise.
import { createAuth, type Auth } from './auth.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { createResetLink, findAccountByEmail } from './password-reset-links.ts';

/** What the command does with these arguments, writing to `print` and `complain`. Returns the exit code. */
export async function resetPasswordFromCommandLine(
  args: string[],
  {
    auth,
    print = console.log,
    complain = console.error,
  }: { auth: Auth; print?: (line: string) => void; complain?: (line: string) => void },
) {
  const [email, ...rest] = args;
  if (!email || rest.length > 0) {
    complain('Usage: node apps/server/src/reset-password-cli.ts <email>');
    return 1;
  }
  const user = await findAccountByEmail(email);
  if (!user) {
    complain(`No account has the address ${email}.`);
    return 1;
  }
  const { url, expiresAt } = await createResetLink(auth, user.id);
  print(`Open this link to choose a new password for ${user.email}. It works once, until ${expiresAt.toISOString()}:`);
  print(url);
  return 0;
}

if (import.meta.main) {
  try {
    // Only the database side of Better Auth is used, so it needs no email or sign-in providers.
    process.exitCode = await resetPasswordFromCommandLine(process.argv.slice(2), {
      auth: createAuth({ multiTenant: config.MULTI_TENANT }),
    });
  } catch (error) {
    console.error('Making a reset link failed:', error);
    process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}
