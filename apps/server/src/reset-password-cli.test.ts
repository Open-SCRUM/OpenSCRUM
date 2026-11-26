import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { selfHosted, signUp, visitor } from './testing.ts';

const { createAuth } = await import('./auth.ts');
const { config } = await import('./config.ts');
const { resetPasswordFromCommandLine } = await import('./reset-password-cli.ts');

/** Runs the command as the server would, keeping what it prints. */
async function run(...args: string[]) {
  const printed: string[] = [];
  const complaints: string[] = [];
  const exitCode = await resetPasswordFromCommandLine(args, {
    auth: createAuth({ multiTenant: false }),
    print: (line) => printed.push(line),
    complain: (line) => complaints.push(line),
  });
  return { exitCode, printed, complaints };
}

describe('the reset password command', () => {
  test('prints a link that resets the password once', async () => {
    // The only account on the instance, so no administrator is left to sign in.
    await signUp(visitor(selfHosted), 'owner@example.com');

    const { exitCode, printed } = await run('Owner@Example.com');
    assert.equal(exitCode, 0);
    const link = new URL(printed.at(-1)!);
    assert.equal(link.origin, new URL(config.PUBLIC_URL).origin);
    assert.equal(link.pathname, '/reset-password');
    const token = link.searchParams.get('token')!;

    const reset = await visitor(selfHosted)('POST', '/api/auth/reset-password', {
      token,
      newPassword: 'a brand new password',
    });
    assert.equal(reset.statusCode, 200, reset.body);
    const signIn = await visitor(selfHosted)('POST', '/api/auth/sign-in/email', {
      email: 'owner@example.com',
      password: 'a brand new password',
    });
    assert.equal(signIn.statusCode, 200);

    const again = await visitor(selfHosted)('POST', '/api/auth/reset-password', {
      token,
      newPassword: 'yet another password',
    });
    assert.equal(again.statusCode, 400);
  });

  test('says so, and exits 1, when no account has the address', async () => {
    const { exitCode, printed, complaints } = await run('nobody@example.com');
    assert.equal(exitCode, 1);
    assert.deepEqual(printed, []);
    assert.match(complaints.join('\n'), /No account has the address nobody@example.com/);
  });

  test('explains how to use it, and exits 1, without exactly one address', async () => {
    for (const args of [[], ['one@example.com', 'two@example.com']]) {
      const { exitCode, complaints } = await run(...args);
      assert.equal(exitCode, 1);
      assert.match(complaints.join('\n'), /Usage: node apps\/server\/src\/reset-password-cli.ts <email>/);
    }
  });

  test('runs as a command of its own', () => {
    // Without an address it stops before reaching the database.
    const result = spawnSync(process.execPath, ['src/reset-password-cli.ts'], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Usage:/);
  });
});
