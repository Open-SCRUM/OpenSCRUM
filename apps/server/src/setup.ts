import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { db } from './db/client.ts';
import { users } from './db/schema.ts';
import { fail } from './http.ts';

// The first run of a self-hosted install. Until the first account exists,
// anyone who can reach the address could create it, so the server prints a
// one-time setup code in its log and the first account can only be created by
// someone who has read it. The code lives in memory only: restarting the
// server prints a new one.

// Letters and digits that cannot be mistaken for each other when read from a log.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A code such as `4F7K-92QD`. */
const generateCode = () => {
  const characters = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return `${characters.slice(0, 4).join('')}-${characters.slice(4).join('')}`;
};

/** Lets the code be typed in lower case, with spaces or without the dash. */
const normalise = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Wrong guesses allowed in a window before every guess is refused until it has passed. */
const MAX_WRONG_GUESSES = 10;
const WINDOW_MS = 15 * 60 * 1000;

export type SetupCodeResult = 'ok' | 'wrong' | 'locked';

/** Whether the code is needed, what it is, and whether a guess at it is right. */
export function createSetupGate({
  announce = (code: string) =>
    console.log(`Setup code: ${code}  (find it again with: docker compose logs app)`),
}: {
  /** Tells the person starting the server what the code is. */
  announce?: (code: string) => void;
} = {}) {
  let code: string | undefined;
  let wrongGuesses: number[] = [];

  const hasAccounts = async () => (await db.$count(users)) > 0;

  /**
   * Whether the install is waiting for its first account. This is the case
   * only while there are no accounts at all, and is what every part of the
   * setup checks first. The first time it is true, the code is made and announced.
   */
  async function isOpen() {
    if (await hasAccounts()) {
      code = undefined;
      wrongGuesses = [];
      return false;
    }
    if (!code) {
      code = generateCode();
      announce(code);
    }
    return true;
  }

  /**
   * Checks a guess. Both sides are hashed first so that the comparison takes
   * the same time however much of the guess is right. Guesses are limited for
   * the whole server rather than per address, because behind a proxy every
   * visitor looks alike. Restarting the server clears the limit.
   */
  async function check(guess: unknown): Promise<SetupCodeResult> {
    if (!(await isOpen()) || !code) return 'wrong';
    const now = Date.now();
    wrongGuesses = wrongGuesses.filter((at) => now - at < WINDOW_MS);
    if (wrongGuesses.length >= MAX_WRONG_GUESSES) return 'locked';
    const digest = (value: string) => createHash('sha256').update(normalise(value)).digest();
    if (typeof guess === 'string' && timingSafeEqual(digest(guess), digest(code))) return 'ok';
    wrongGuesses.push(now);
    return 'wrong';
  }

  return { isOpen, check };
}

export type SetupGate = ReturnType<typeof createSetupGate>;

/** The instance's own gate, which prints its code to the server's log. */
export const setupGate = createSetupGate();

const codeSchema = z.object({ code: z.string().max(100) });

/** What the first-run wizard asks of the server before there is an account to sign in to. */
export const setupRoutes: FastifyPluginAsync<{ gate?: SetupGate; multiTenant: boolean }> = async (
  app,
  { gate, multiTenant },
) => {
  // Whether to show the wizard, and whether it creates an organisation too
  // (the hosted service has none to create). Without a gate (as in most
  // tests) the wizard is never shown.
  app.get('/api/setup', async () => ({ open: gate ? await gate.isOpen() : false, multiTenant }));

  // Lets the wizard say at once that the code is wrong, before asking for the account.
  app.post('/api/setup/code', async (request) => {
    if (!gate || !(await gate.isOpen())) fail(404, 'This install is already set up.');
    const body = codeSchema.safeParse(request.body);
    if (!body.success) fail(400, 'Enter the setup code.');
    const result = await gate.check(body.data.code);
    if (result === 'locked') fail(429, 'Too many wrong codes. Wait a few minutes, or restart the server to get a new one.');
    if (result === 'wrong') fail(403, 'That setup code is not right. Check the server log for the current one.');
    return { ok: true };
  });
};
