// The sample data the accessibility suite looks at, made through the same
// public API the web app uses: the first-run setup, an organisation with an
// owner and a member, a team, and one meeting of each kind, with guest links
// where a meeting can have them. Votes, reveals and guests joining are done
// by the tests themselves, in the browser, so that those states are reached
// the way a person reaches them.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { PASSWORD, paths, PROJECTS } from './environment.ts';

type Method = 'GET' | 'POST' | 'PUT';

/** A caller that keeps its cookies between requests, like a browser. */
function client(baseURL: string) {
  const cookies = new Map<string, string>();
  async function call<T = unknown>(method: Method, url: string, body?: unknown): Promise<T> {
    const response = await fetch(new URL(url, baseURL), {
      method,
      headers: {
        origin: baseURL,
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';');
      const separator = pair.indexOf('=');
      cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${url} answered ${response.status}: ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }
  /** These cookies as a Playwright storage state, so that a test's browser is signed in as this caller. */
  const storageState = () => ({
    cookies: [...cookies].map(([name, value]) => ({
      name,
      value,
      domain: 'localhost',
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax' as const,
    })),
    origins: [],
  });
  return Object.assign(call, { storageState });
}

type Id = { id: string };

/** The secret of a meeting's guest link, read back from its state after turning the link on. */
async function guestLink(call: ReturnType<typeof client>, base: string) {
  await call('POST', `${base}/guest-link`, {});
  const state = await call<Record<string, unknown>>('GET', base);
  const found = JSON.stringify(state).match(/"guestLink":"([^"]+)"/)?.[1];
  if (!found) throw new Error(`${base} has no guest link after turning it on`);
  return found;
}

export async function seed(baseURL: string, setupCode: string) {
  const owner = client(baseURL);
  await owner('POST', '/api/auth/sign-up/email', {
    name: 'Alex Morgan',
    email: 'alex@example.com',
    password: PASSWORD,
    setupCode,
    locale: 'en-GB',
  });
  await owner('POST', '/api/auth/organization/create', { name: 'Acme', slug: 'acme' });

  const invitation = await owner<Id>('POST', '/api/auth/organization/invite-member', {
    email: 'jordan@example.com',
    role: 'member',
  });
  const member = client(baseURL);
  await member('POST', '/api/auth/sign-up/email', {
    name: 'Jordan Lee',
    email: 'jordan@example.com',
    password: PASSWORD,
    invitationId: invitation.id,
    locale: 'en-GB',
  });
  await member('POST', '/api/auth/organization/accept-invitation', { invitationId: invitation.id });

  const team = await owner<Id>('POST', '/api/teams', { name: 'Platform', key: 'PLT' });
  const teamId = team.id;
  // Both are in the team, so that its stand-ups and capacity plans have people in them.
  for (const person of [owner, member]) {
    const { user } = await person<{ user: Id }>('GET', '/api/auth/get-session');
    await owner('PUT', `/api/teams/${teamId}/members/${user.id}`, { role: 'member' });
  }
  await owner('PUT', '/api/planning/guest-links-allowed', { allowed: true });

  // One of each meeting for each project (see playwright.config.ts), so
  // that the votes and reveals of one never meet another's.
  async function meetings(label: string) {
    // Planning poker, live, with stories and a guest link.
    const planning = await owner<Id>('POST', '/api/planning/sessions', { name: `Sprint 42 planning (${label})`, teamId });
    const planningBase = `/api/planning/sessions/${planning.id}`;
    for (const title of ['Sign in with a passkey', 'Export the backlog as CSV', 'Faster search on the board']) {
      await owner('POST', `${planningBase}/stories`, { title, description: `As a user I want ${title.toLowerCase()}.` });
    }
    const planningGuestLink = await guestLink(owner, planningBase);

    // Planning poker for the keyboard checks, which vote and reveal in it, so
    // that the session above is still before its votes when its own test starts.
    const keyboardPlanning = await owner<Id>('POST', '/api/planning/sessions', {
      name: `Keyboard planning (${label})`,
      teamId,
    });
    await owner('POST', `/api/planning/sessions/${keyboardPlanning.id}/stories`, { title: 'Undo a deleted card' });

    // Planning poker, async.
    const asyncPlanning = await owner<Id>('POST', '/api/planning/sessions', {
      name: `Async estimates (${label})`,
      teamId,
      async: {},
    });
    await owner('POST', `/api/planning/sessions/${asyncPlanning.id}/stories`, { title: 'Archive old sprints' });

    // A retrospective, live, with a guest link, and an async one with an icebreaker.
    const retrospective = await owner<Id>('POST', '/api/retrospectives', {
      name: `Sprint 41 retrospective (${label})`,
      teamId,
      template: 'went-well',
    });
    const retrospectiveGuestLink = await guestLink(owner, `/api/retrospectives/${retrospective.id}`);
    const asyncRetrospective = await owner<Id>('POST', '/api/retrospectives', {
      name: `Quarter retrospective (${label})`,
      teamId,
      template: 'start-stop-continue',
      icebreaker: true,
      async: {},
    });

    // Refinement, with stories and a guest link.
    const refinement = await owner<Id>('POST', '/api/refinements', { name: `Backlog refinement (${label})`, teamId });
    const refinementBase = `/api/refinements/${refinement.id}`;
    for (const title of ['Audit log for settings', 'Bulk move stories']) {
      await owner('POST', `${refinementBase}/stories`, { title });
    }
    const refinementGuestLink = await guestLink(owner, refinementBase);

    // A health check with a guest link.
    const healthCheck = await owner<Id>('POST', '/api/health-checks', { name: `Team health (${label})`, teamId });
    const healthCheckGuestLink = await guestLink(owner, `/api/health-checks/${healthCheck.id}`);

    // A stand-up.
    const standup = await owner<Id>('POST', '/api/standups', { name: `Daily stand-up (${label})`, teamId });

    return {
      planning: { id: planning.id, guestLink: planningGuestLink },
      keyboardPlanning: { id: keyboardPlanning.id },
      asyncPlanning: { id: asyncPlanning.id },
      retrospective: { id: retrospective.id, guestLink: retrospectiveGuestLink },
      asyncRetrospective: { id: asyncRetrospective.id },
      refinement: { id: refinement.id, guestLink: refinementGuestLink },
      healthCheck: { id: healthCheck.id, guestLink: healthCheckGuestLink },
      standup: { id: standup.id },
    };
  }
  const byProject: Record<string, Awaited<ReturnType<typeof meetings>>> = {};
  for (const project of PROJECTS) byProject[project] = await meetings(project);

  // A capacity plan for the next fortnight.
  const start = new Date();
  const end = new Date(start.getTime() + 13 * 24 * 60 * 60 * 1000);
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const capacity = await owner<Id>('POST', '/api/capacity/plans', {
    teamId,
    sprint: { kind: 'dates', startDate: day(start), endDate: day(end) },
  });

  writeFileSync(path.join(paths.state, 'owner.json'), JSON.stringify(owner.storageState()));
  writeFileSync(path.join(paths.state, 'member.json'), JSON.stringify(member.storageState()));

  return { teamId, capacity: { id: capacity.id }, meetings: byProject };
}

export type Seeded = Awaited<ReturnType<typeof seed>>;
