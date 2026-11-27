// Starts what the accessibility suite runs against, once for the whole run:
// a fresh database, the real server serving the built web app, and a sample
// organisation with one meeting of each kind (see seed.ts). Returns the
// teardown, which stops the server and drops the database.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { baseURL, paths, port } from './environment.ts';
import { seed } from './seed.ts';

const DATABASE = `openscrum_a11y_${port}`;

/** The URL of the same PostgreSQL server, on another database. */
function onDatabase(url: string, name: string) {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

async function recreateDatabase(serverUrl: string) {
  const admin = postgres(onDatabase(serverUrl, 'postgres'), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
    await admin.unsafe(`create database ${DATABASE}`);
  } finally {
    await admin.end();
  }
}

async function dropDatabase(serverUrl: string) {
  const admin = postgres(onDatabase(serverUrl, 'postgres'), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${DATABASE} with (force)`);
  } finally {
    await admin.end();
  }
}

/** Starts the server and resolves with the setup code it prints once it is listening. */
function startServer(databaseUrl: string): Promise<{ server: ChildProcess; setupCode: string }> {
  const server = spawn(process.execPath, ['src/index.ts'], {
    cwd: paths.server,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      HOST: '127.0.0.1',
      PORT: String(port),
      PUBLIC_URL: baseURL,
      WEB_DIST: paths.webDist,
      AUTH_SECRET: randomBytes(32).toString('base64'),
      MULTI_TENANT: 'false',
      REALTIME: 'memory',
      // The suite signs in and joins as guests many times in a minute.
      RATE_LIMITS: 'off',
      // No email, so that accounts work as soon as they are made.
      EMAIL_FROM: '',
      RESEND_API_KEY: '',
      SMTP_URL: '',
      INSTANCE_ADMIN_EMAILS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return new Promise((resolve, reject) => {
    let output = '';
    let setupCode: string | undefined;
    let listening = false;
    const timer = setTimeout(() => {
      server.kill();
      reject(new Error(`The server did not start within 60 seconds. Its output:\n${output}`));
    }, 60_000);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      setupCode ??= output.match(/Setup code: ([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
      listening ||= output.includes('Server listening') || output.includes(`:${port}`);
      if (setupCode && listening) {
        clearTimeout(timer);
        resolve({ server, setupCode });
      }
    };
    server.stdout!.on('data', read);
    server.stderr!.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (process.env.A11Y_SERVER_LOG) process.stderr.write(chunk);
    });
    server.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`The server stopped (exit code ${code}) before it was ready. Its output:\n${output}`));
    });
  });
}

export default async function globalSetup() {
  const serverUrl = process.env.DATABASE_URL;
  if (!serverUrl) {
    throw new Error(
      'Set DATABASE_URL (or copy .env into the repository root) to a PostgreSQL server the suite can create a database on.',
    );
  }
  if (!existsSync(path.join(paths.webDist, 'index.html'))) {
    throw new Error('Build the web app first: pnpm build');
  }

  await recreateDatabase(serverUrl);
  const { server, setupCode } = await startServer(onDatabase(serverUrl, DATABASE));

  try {
    mkdirSync(paths.state, { recursive: true });
    rmSync(path.join(paths.state, '..', 'violations.jsonl'), { force: true });
    const seeded = await seed(baseURL, setupCode);
    writeFileSync(path.join(paths.state, 'seed.json'), JSON.stringify(seeded, null, 2));
  } catch (error) {
    server.kill();
    throw error;
  }

  return async () => {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    if (server.exitCode === null) server.kill('SIGKILL');
    if (!process.env.A11Y_KEEP_DATABASE) await dropDatabase(serverUrl);
  };
}
