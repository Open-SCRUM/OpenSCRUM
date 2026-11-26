// Where the suite's server listens and which database it uses. Read once by
// the config (for the browser's base URL) and by the global setup.
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

// The development .env, when there is one, gives the PostgreSQL server to
// make the throwaway database on. CI sets DATABASE_URL itself.
try {
  process.loadEnvFile(path.join(root, '.env'));
} catch {
  // No .env: the environment has to say where PostgreSQL is.
}

/** The port the server listens on: A11Y_PORT, else the first of this machine's assigned ports, else 4310. */
export const port = Number(process.env.A11Y_PORT ?? process.env.HANGAR_PORT_BASE ?? 4310);
export const baseURL = `http://localhost:${port}`;

export const paths = {
  root,
  server: path.join(root, 'apps/server'),
  webDist: path.join(root, 'apps/web/dist'),
  /** What the global setup hands the tests: the seeded meetings' ids and the signed-in browser state. */
  state: path.join(root, 'e2e/results/state'),
};

/** The password of every seeded account. */
export const PASSWORD = 'correct horse battery staple';

/** The Playwright projects: every page in both themes, on a desktop and on a phone. */
export const PROJECTS = ['desktop-dark', 'desktop-light', 'phone-dark', 'phone-light'] as const;
