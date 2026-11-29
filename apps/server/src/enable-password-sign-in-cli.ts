// Emergency recovery CLI to re-enable email and password sign-in when an
// instance administrator has disabled it in Instance settings and their SSO
// provider is unreachable or misconfigured:
//   pnpm --filter @openscrum/server enable-password-sign-in
//   node apps/server/src/enable-password-sign-in-cli.ts
//   docker compose exec app node apps/server/src/enable-password-sign-in-cli.ts
// Exits 0 once password sign-in is re-enabled in the database, or 1 if
// DISABLE_PASSWORD_SIGN_IN=true is pinned in the server's environment.
import { eq } from 'drizzle-orm';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { instanceSettings } from './db/schema.ts';

/** Re-enables email and password sign-in from the command line. Returns the exit code. */
export async function enablePasswordSignInFromCommandLine({
  envSetting = config.DISABLE_PASSWORD_SIGN_IN,
  print = console.log,
  complain = console.error,
}: {
  envSetting?: string | undefined;
  print?: (line: string) => void;
  complain?: (line: string) => void;
} = {}) {
  const removed = await db
    .delete(instanceSettings)
    .where(eq(instanceSettings.key, 'DISABLE_PASSWORD_SIGN_IN'))
    .returning({ key: instanceSettings.key });

  if (envSetting === 'true') {
    complain(
      'DISABLE_PASSWORD_SIGN_IN=true is set in the server environment (.env), which takes priority over saved settings. Remove it or set DISABLE_PASSWORD_SIGN_IN=false and restart the server.',
    );
    return 1;
  }

  if (removed.length > 0) {
    print(
      'Email and password sign-in has been re-enabled in the database. Restart the OpenSCRUM server for the running process to pick up the change.',
    );
  } else {
    print('Email and password sign-in is already enabled (no saved setting disabled it).');
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await enablePasswordSignInFromCommandLine();
  } catch (error) {
    console.error('Re-enabling email and password sign-in failed:', error);
    process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}
