/** An error whose message is fit to show to the person using the assistant. */
export class OpenScrumError extends Error {}

/** What OpenSCRUM answers with when a request fails: Fastify's usual error body. */
type ErrorBody = { message?: unknown };

/**
 * Reads the address and token from the environment. The token is only ever
 * held here and sent in the `Authorization` header: it is never put in a
 * message, a log or an error.
 */
export function readConfig(env: NodeJS.ProcessEnv): { url: string; token: string } {
  const url = env.OPENSCRUM_URL?.trim();
  const token = env.OPENSCRUM_TOKEN?.trim();
  if (!url) {
    throw new OpenScrumError(
      'OPENSCRUM_URL is not set. Set it to the address of your OpenSCRUM, for example https://app.open-scrum.com.',
    );
  }
  if (!token) {
    throw new OpenScrumError(
      'OPENSCRUM_TOKEN is not set. Make a personal API token under Account → API tokens in OpenSCRUM and set it here.',
    );
  }
  try {
    new URL(url);
  } catch {
    throw new OpenScrumError(`OPENSCRUM_URL is not a web address: ${url}`);
  }
  return { url, token };
}

/** A small client for the OpenSCRUM REST API, using a personal API token. */
export class OpenScrumClient {
  readonly #base: string;
  readonly #token: string;

  constructor(url: string, token: string) {
    // A trailing slash would double up when the path is added.
    this.#base = url.replace(/\/+$/, '');
    this.#token = token;
  }

  /** Sends one request and returns the parsed JSON, or `null` when the answer has no body. */
  async request(method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.#base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#token}`,
          accept: 'application/json',
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch {
      // The reason is left out on purpose: it can contain the address and nothing helpful.
      throw new OpenScrumError(`Could not reach OpenSCRUM at ${this.#base}. Check OPENSCRUM_URL and the network.`);
    }
    if (!response.ok) throw new OpenScrumError((await explain(response)).replaceAll(this.#token, '[token]'));
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : null;
  }

  get(path: string): Promise<unknown> {
    return this.request('GET', path);
  }

  post(path: string, body: object): Promise<unknown> {
    return this.request('POST', path, body);
  }
}

/** Turns a failed response into a message that says what to do about it. The caller hides the token from it. */
async function explain(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as ErrorBody | null;
  const detail = typeof body?.message === 'string' ? body.message : null;
  switch (response.status) {
    case 401:
      return 'OpenSCRUM did not accept the token: it is wrong, expired or revoked. Make a new one under Account → API tokens and update OPENSCRUM_TOKEN.';
    case 403:
      return detail ?? 'You may not do this.';
    case 404:
      return 'Not found. It does not exist in the token’s organisation: check the id (the list tools show them).';
    case 429:
      return 'OpenSCRUM is limiting this token to 600 requests a minute. Wait a minute and try again.';
    default:
      return detail ?? `OpenSCRUM answered with status ${response.status}.`;
  }
}
