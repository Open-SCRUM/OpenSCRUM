import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, describe, mock, test } from 'node:test';
import {
  standupDayOf,
  type CapacityTrackerData,
  type PlanningState,
  type RefinementState,
  type RetrospectiveState,
  type SprintListing,
  type StorySync,
} from '@openscrum/shared';

// The operator's Microsoft app, which Azure DevOps signs in with, set before
// anything reads the configuration.
process.env.MICROSOFT_CLIENT_ID = 'microsoft-client-id';
process.env.MICROSOFT_CLIENT_SECRET = 'microsoft-client-secret';

const { db, organisationWithMember, selfHosted, sql, visitor } = await import('./testing.ts');
type Visitor = ReturnType<typeof visitor>;
const { config } = await import('./config.ts');
const { htmlDescription, htmlToMarkdown, markdownToHtml } = await import('./trackers/html.ts');
const { normaliseAzureOrganization } = await import('./trackers/azure-devops.ts');

const ORG = 'https://dev.azure.com/contoso';

// ── The pretend Azure DevOps ────────────────────────────────────────────────

const FABRIKAM = '11111111-1111-4111-8111-111111111111';
const TAILSPIN = '22222222-2222-4222-8222-222222222222';
const FABRIKAM_TEAM = 'aaaaaaaa-0000-4000-8000-000000000001';
const WEB_TEAM = 'aaaaaaaa-0000-4000-8000-000000000002';
const TAILSPIN_TEAM = 'aaaaaaaa-0000-4000-8000-000000000003';
const AGILE = 'adcc42ab-9882-485e-a3ed-7678f01f66bc';
const TAILSPIN_PROCESS = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SCRUM = '6b724908-ef14-45cf-84f8-768b5384da45';
const iteration = (number: number) => `bbbbbbbb-0000-4000-8000-00000000000${number}`;
/** How a sprint is known, as the adapter writes it: the project, the team and the iteration. */
const sprintId = (team: string, number: number) =>
  [FABRIKAM, team, iteration(number)].map((id) => id.replace(/-/g, '')).join('.');

/** The people the pretend Azure DevOps knows, by the token each signs in with. */
const PEOPLE = {
  owner: { id: 'f0000000-0000-4000-8000-000000000001', name: 'Ada Owner', email: 'owner@example.com' },
  member: { id: 'f0000000-0000-4000-8000-000000000002', name: 'Ben Member', email: 'member@example.com' },
  nobody: { id: 'f0000000-0000-4000-8000-000000000003', name: 'Nia Nobody', email: 'nobody@example.com' },
};
type Person = keyof typeof PEOPLE;

/** What each kind of work item has: its states, by category, and its fields. */
const TYPES: Record<string, Record<string, { states: [string, string][]; fields: string[] }>> = {
  [FABRIKAM]: {
    'User Story': {
      states: [['New', 'Proposed'], ['Active', 'InProgress'], ['Resolved', 'Resolved'], ['Closed', 'Completed'], ['Removed', 'Removed']],
      fields: ['Microsoft.VSTS.Scheduling.StoryPoints', 'Custom.Points'],
    },
    Bug: {
      states: [['New', 'Proposed'], ['Active', 'InProgress'], ['Resolved', 'Resolved'], ['Closed', 'Completed']],
      fields: ['Microsoft.VSTS.Scheduling.StoryPoints', 'Custom.Points', 'Microsoft.VSTS.TCM.ReproSteps'],
    },
    Task: { states: [['New', 'Proposed'], ['Active', 'InProgress'], ['Closed', 'Completed']], fields: [] },
  },
  [TAILSPIN]: {
    'Product Backlog Item': {
      states: [['New', 'Proposed'], ['Committed', 'InProgress'], ['Done', 'Completed'], ['Removed', 'Removed']],
      fields: ['Microsoft.VSTS.Scheduling.Effort'],
    },
    Task: { states: [['To Do', 'Proposed'], ['In Progress', 'InProgress'], ['Done', 'Completed']], fields: [] },
  },
};
const CATEGORIES: Record<string, { referenceName: string; default: string; types: string[] }[]> = {
  [FABRIKAM]: [
    { referenceName: 'Microsoft.RequirementCategory', default: 'User Story', types: ['User Story'] },
    { referenceName: 'Microsoft.BugCategory', default: 'Bug', types: ['Bug'] },
    { referenceName: 'Microsoft.TaskCategory', default: 'Task', types: ['Task'] },
  ],
  [TAILSPIN]: [
    { referenceName: 'Microsoft.RequirementCategory', default: 'Product Backlog Item', types: ['Product Backlog Item'] },
    { referenceName: 'Microsoft.TaskCategory', default: 'Task', types: ['Task'] },
  ],
};

/** Where each API is, as Azure DevOps tells the SDK when it asks (OPTIONS /_apis/{area}). */
const LOCATIONS: Record<string, [string, string, string][]> = {
  wit: [
    ['1a9c53f7-f243-4447-b110-35ef023636e4', 'wiql', '{project}/{team}/_apis/{area}/{resource}/{id}'],
    ['72c7ddf8-2cdc-4f60-90cd-ab71c14a399b', 'workItems', '{project}/_apis/{area}/{resource}/{id}'],
    ['62d3d110-0047-428c-ad3c-4fe872c91c74', 'workItems', '{project}/_apis/{area}/{resource}/${type}'],
    ['608aac0a-32e1-4493-a863-b9cf4566d257', 'comments', '{project}/_apis/{area}/workItems/{workItemId}/{resource}/{commentId}'],
    ['bc15bc60-e7a8-43cb-ab01-2106be3983a1', 'tags', '{project}/_apis/{area}/{resource}/{tagIdOrName}'],
    ['7c8d7a76-4a09-43e8-b5df-bd792f4ac6aa', 'workItemTypes', '{project}/_apis/{area}/{resource}/{type}'],
    ['9b9f5734-36c8-415e-ba67-f83b45c31408', 'workItemTypeCategories', '{project}/_apis/{area}/{resource}/{category}'],
    ['a70579d1-f53a-48ee-a5be-7be8659023b9', 'classificationNodes', '{project}/_apis/{area}/{resource}'],
    ['b51fd764-e5c2-4b9b-aaf7-3395cf4bdd94', 'fields', '{project}/_apis/{area}/{resource}/{fieldNameOrRefName}'],
  ],
  core: [
    ['603fe2ac-9723-48b9-88ad-09305aa6c6e1', 'projects', '_apis/{resource}/{*projectId}'],
    ['7a4d9ee9-3433-4347-b47a-7a80f1cf307e', 'teams', '_apis/{resource}'],
  ],
  work: [
    ['c9175577-28a1-4b06-9197-8636af9f64ad', 'iterations', '{project}/{team}/_apis/{area}/teamsettings/{resource}/{id}'],
    ['5b3ef1a6-d3ab-44cd-bafd-c7f45db850fa', 'workItems', '{project}/{team}/_apis/{area}/teamsettings/iterations/{iterationId}/{resource}'],
    ['07ced576-58ed-49e6-9c1e-5cb53ab8bf2a', 'teamFieldValues', '{project}/{team}/_apis/{area}/teamsettings/{resource}'],
    ['c3c1012b-bea7-49d7-b45e-1664e566f84c', 'teamSettings', '{project}/{team}/_apis/{area}/{resource}'],
  ],
  processes: [['02cc6a73-5cfb-427d-8c8e-b49fb086e8af', 'processes', '_apis/work/{resource}/{processTypeId}']],
  Profile: [['f83735dc-483f-4238-a291-d45f6080a9af', 'profiles', '_apis/{area}/{resource}/{id}']],
};

type WorkItem = { id: number; rev: number; fields: Record<string, unknown> };
type Request = { method: string; host: string; path: string; url: URL; person: Person | null; body: any };

/** The WIQL the adapter writes, read well enough to answer it: comparisons joined by AND and OR. */
function wiqlMatcher(query: string): { matches: (item: WorkItem) => boolean } {
  const where = /\bWHERE\b([\s\S]*?)(?:\bORDER BY\b[\s\S]*)?$/i.exec(query)?.[1];
  if (!/^\s*SELECT \[System\.Id\] FROM WorkItems WHERE /i.test(query) || !where) throw new Error('The query statement is not valid.');
  const tokens = [...where.matchAll(/\s*(\(|\)|\[[^\]]+\]|'(?:[^']|'')*'|\d+|<>|=|,|[A-Za-z]+)/g)].map((match) => match[1]!);
  let at = 0;
  const peek = () => tokens[at]?.toUpperCase();
  const take = () => tokens[at++] ?? '';
  const literal = (token: string): string | number =>
    token.startsWith("'") ? token.slice(1, -1).replace(/''/g, "'") : /^\d+$/.test(token) ? Number(token) : (() => {
      throw new Error(`Expected a value, not ${token}`);
    })();
  const valueOf = (item: WorkItem, field: string) => {
    const value = item.fields[field];
    if (field === 'System.AssignedTo') return (value as { uniqueName?: string } | undefined)?.uniqueName ?? '';
    if (field === 'System.Id') return item.id;
    return value ?? '';
  };
  const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
  type Test = (item: WorkItem) => boolean;
  function comparison(): Test {
    const field = take();
    if (!/^\[.+\]$/.test(field)) throw new Error(`Expected a field, not ${field}`);
    const name = field.slice(1, -1);
    const operator = take().toUpperCase();
    if (operator === 'IN' || (operator === 'NOT' && take().toUpperCase() === 'IN')) {
      if (take() !== '(') throw new Error('Expected a list');
      const values: (string | number)[] = [];
      while (peek() !== ')') {
        values.push(literal(take()));
        if (peek() === ',') take();
      }
      take();
      const inside: Test = (item) => values.some((value) => same(valueOf(item, name), value));
      return operator === 'IN' ? inside : (item) => !inside(item);
    }
    const value = literal(take());
    switch (operator) {
      case '=':
        return (item) => same(valueOf(item, name), value);
      case '<>':
        return (item) => !same(valueOf(item, name), value);
      case 'UNDER':
        return (item) => {
          const path = String(valueOf(item, name)).toLowerCase();
          return path === String(value).toLowerCase() || path.startsWith(`${String(value).toLowerCase()}\\`);
        };
      case 'CONTAINS':
        return (item) => String(valueOf(item, name)).toLowerCase().includes(String(value).toLowerCase());
      default:
        throw new Error(`Unknown operator ${operator}`);
    }
  }
  function unary(): Test {
    if (peek() === '(') {
      take();
      const inner = or();
      if (take() !== ')') throw new Error('Expected )');
      return inner;
    }
    return comparison();
  }
  function and(): Test {
    const parts = [unary()];
    while (peek() === 'AND') {
      take();
      parts.push(unary());
    }
    return (item) => parts.every((part) => part(item));
  }
  function or(): Test {
    const parts = [and()];
    while (peek() === 'OR') {
      take();
      parts.push(and());
    }
    return (item) => parts.some((part) => part(item));
  }
  const matches = or();
  if (at < tokens.length) throw new Error(`Unexpected ${tokens[at]}`);
  return { matches };
}

/**
 * Starts the pretend Azure DevOps Services: the organisation contoso, with
 * the projects Fabrikam (Agile, with the teams Fabrikam Team and Web) and
 * Tailspin (a process inherited from Scrum), and its sign-in at Microsoft
 * Entra ID. The SDK's requests (made with Node's https) are sent to a local
 * server instead, and MSAL's (made with fetch) are answered directly.
 *
 * - `owner@example.com` is a Project Collection Administrator.
 * - `member@example.com` administers only Tailspin.
 * - `nobody@example.com` administers nothing.
 */
function pretendAzure(port: number) {
  const requests: Request[] = [];
  const settings = {
    /** Whom the next Microsoft sign-in is. */
    signingIn: 'owner' as Person,
    /** The organisations each person is a member of. */
    organizations: { owner: ['contoso', 'northwind'], member: ['contoso'], nobody: [] } as Record<Person, string[]>,
    /** Whether Microsoft refuses a refresh token, as when consent was taken back or it expired. */
    refreshRefused: false,
    accessLifetimeSeconds: 3600,
    /** Fields the organisation does not have at all, which asking for is refused. */
    unknownFields: new Set<string>(),
  };
  let issued = 0;
  const accessTokens = new Map<string, Person>();
  const refreshTokens = new Map<string, Person>();
  let tokenRequests = 0;

  let stamp = Date.parse('2026-11-01T09:00:00Z');
  const changed = () => new Date((stamp += 60_000)).toISOString();
  const person = (who: Person) => ({ displayName: PEOPLE[who].name, uniqueName: PEOPLE[who].email });
  const items = new Map<number, WorkItem>();
  const add = (id: number, project: string, type: string, title: string, fields: Record<string, unknown> = {}) =>
    items.set(id, {
      id,
      rev: 1,
      fields: {
        'System.Id': id,
        'System.TeamProject': project,
        'System.WorkItemType': type,
        'System.Title': title,
        'System.State': 'New',
        'System.AreaPath': project,
        'System.IterationPath': project,
        'System.ChangedDate': changed(),
        ...fields,
      },
    });
  const web = 'Fabrikam\\Web';
  const sprint = (number: number) => `Fabrikam\\Sprint ${number}`;
  add(101, 'Fabrikam', 'User Story', 'Dark mode', {
    'System.State': 'Active',
    'System.AreaPath': web,
    'System.IterationPath': sprint(4),
    'System.Tags': 'ui; web',
    'System.AssignedTo': person('member'),
    'System.Description': '<div>Make it <b>dark</b>.</div><div><br></div><ul><li>At night</li></ul>',
    'Microsoft.VSTS.Scheduling.StoryPoints': 5,
  });
  add(102, 'Fabrikam', 'User Story', 'Password reset', { 'System.AssignedTo': person('member'), 'Microsoft.VSTS.Scheduling.StoryPoints': 3 });
  add(103, 'Fabrikam', 'Bug', 'Crash on save', {
    'System.State': 'Active',
    'System.AreaPath': web,
    'System.IterationPath': sprint(4),
    'System.AssignedTo': person('member'),
    // An Agile bug's form shows its Repro Steps, not a Description.
    'Microsoft.VSTS.TCM.ReproSteps': '<div>Open a file and press <b>Save</b>.</div>',
  });
  add(104, 'Fabrikam', 'Task', 'Write the tests', {
    'System.State': 'Active',
    'System.AreaPath': web,
    'System.IterationPath': sprint(4),
    'System.AssignedTo': person('member'),
  });
  add(105, 'Fabrikam', 'User Story', 'Old feature', { 'System.State': 'Closed', 'System.AreaPath': web, 'System.IterationPath': sprint(3), 'Microsoft.VSTS.Scheduling.StoryPoints': 8 });
  add(106, 'Fabrikam', 'User Story', 'Search', { 'System.State': 'Closed', 'System.AreaPath': web, 'System.IterationPath': sprint(2), 'Microsoft.VSTS.Scheduling.StoryPoints': 5 });
  add(107, 'Fabrikam', 'Bug', 'Typo', { 'System.State': 'Closed', 'System.AreaPath': web, 'System.IterationPath': sprint(2), 'Microsoft.VSTS.Scheduling.StoryPoints': 3 });
  add(108, 'Fabrikam', 'User Story', 'Sign-up', { 'System.State': 'Closed', 'System.AreaPath': web, 'System.IterationPath': sprint(1), 'Microsoft.VSTS.Scheduling.StoryPoints': 2 });
  add(109, 'Fabrikam', 'User Story', 'Dropped', { 'System.State': 'Removed', 'System.AreaPath': web, 'System.IterationPath': sprint(3), 'Microsoft.VSTS.Scheduling.StoryPoints': 13 });
  add(110, 'Fabrikam', 'User Story', 'Exports', {
    'System.State': 'Resolved',
    'System.AreaPath': web,
    'System.IterationPath': sprint(3),
    'System.AssignedTo': person('member'),
    'Microsoft.VSTS.Scheduling.StoryPoints': 2,
  });
  add(111, 'Fabrikam', 'User Story', 'Mobile login', {
    'System.State': 'Active',
    'System.AreaPath': 'Fabrikam\\Mobile',
    'System.IterationPath': sprint(4),
    'System.AssignedTo': person('owner'),
    'Microsoft.VSTS.Scheduling.StoryPoints': 3,
  });
  add(201, 'Tailspin', 'Product Backlog Item', 'Booking', {
    'System.State': 'Committed',
    'System.AssignedTo': person('owner'),
    'Microsoft.VSTS.Scheduling.Effort': 8,
  });
  // A closed bug that has only a Description, as one changed from another type can.
  add(112, 'Fabrikam', 'Bug', 'Legacy bug', { 'System.State': 'Closed', 'System.Description': '<p>Old text</p>' });
  let nextId = 300;
  const comments = new Map<number, { workItem: number; text: string }>();
  const tags: Record<string, string[]> = { [FABRIKAM]: ['ui', 'web', 'backend'], [TAILSPIN]: [] };
  const projects = [
    { id: FABRIKAM, name: 'Fabrikam', process: { templateName: 'Agile', templateTypeId: AGILE } },
    { id: TAILSPIN, name: 'Tailspin', process: { templateName: 'Tailspin Scrum', templateTypeId: TAILSPIN_PROCESS } },
  ];
  const teams: Record<string, { id: string; name: string; areas: { value: string; includeChildren: boolean }[]; default: string }[]> = {
    [FABRIKAM]: [
      { id: FABRIKAM_TEAM, name: 'Fabrikam Team', areas: [{ value: 'Fabrikam', includeChildren: true }], default: 'Fabrikam' },
      { id: WEB_TEAM, name: 'Web', areas: [{ value: web, includeChildren: true }], default: web },
    ],
    [TAILSPIN]: [{ id: TAILSPIN_TEAM, name: 'Tailspin Team', areas: [{ value: 'Tailspin', includeChildren: true }], default: 'Tailspin' }],
  };
  const iterations = [1, 2, 3, 4, 5].map((number) => {
    const start = new Date(Date.UTC(2026, 9, 5 + (number - 1) * 14));
    const finish = new Date(start.getTime() + 11 * 86_400_000);
    return {
      id: iteration(number),
      name: `Sprint ${number}`,
      path: sprint(number),
      attributes: {
        startDate: start.toISOString(),
        finishDate: finish.toISOString(),
        timeFrame: number < 4 ? 'past' : number === 4 ? 'current' : 'future',
      },
    };
  });
  /** Who administers what: the organisation, and each project. */
  const administers = (who: Person, project?: string) =>
    who === 'owner' || (who === 'member' && project === TAILSPIN);
  const projectOf = (idOrName: string) =>
    projects.find((project) => project.id === idOrName.toLowerCase() || project.name.toLowerCase() === idOrName.toLowerCase());

  const json = (body: unknown, status = 200) => ({ status, body });
  const failure = (status: number, message: string) => json({ message, typeKey: 'Pretend' }, status);
  const collection = (value: unknown[]) => json({ count: value.length, value });

  function answerAzure(request: Request): { status: number; body: unknown } {
    const { method, host, url, body } = request;
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const area = (name: string) => (segments.at(-1) === name ? name : undefined);

    if (method === 'OPTIONS') {
      const known = LOCATIONS[segments.at(-1)!] ?? [];
      return collection(
        known.map(([id, resourceName, routeTemplate]) => ({
          id,
          area: segments.at(-1),
          resourceName,
          routeTemplate,
          resourceVersion: 9,
          minVersion: '1.0',
          maxVersion: '7.2',
          releasedVersion: '7.1',
        })),
      );
    }
    if (!request.person) return failure(401, 'TF400813: The user is not authorized to access this resource.');
    const who = request.person;

    if (host === 'app.vssps.visualstudio.com') {
      if (url.pathname.toLowerCase() === '/_apis/profile/profiles/me') return json({ id: PEOPLE[who].id, displayName: PEOPLE[who].name });
      if (url.pathname === '/_apis/accounts') {
        if (url.searchParams.get('memberId') !== PEOPLE[who].id) return failure(403, 'Not yours.');
        return collection(settings.organizations[who].map((accountName) => ({ accountName, accountUri: `https://${accountName}.vssps.visualstudio.com/` })));
      }
      return failure(404, 'Not found');
    }
    if (host !== 'dev.azure.com' || segments[0] !== 'contoso') return failure(404, 'Not found');
    const rest = segments.slice(1);
    const path = rest.join('/');
    void area;

    if (path === '_apis/connectionData') return json({ authenticatedUser: { id: PEOPLE[who].id, providerDisplayName: PEOPLE[who].name } });

    const permission = /^_apis\/permissions\/([0-9a-f-]+)\/2$/.exec(path);
    if (permission) {
      const tokens = (url.searchParams.get('tokens') ?? '').split(',');
      return collection(
        tokens.map((token) =>
          permission[1] === '3e65f728-f8bc-4ecd-8764-7e378b19bfa7'
            ? token === 'NAMESPACE' && who === 'owner'
            : administers(who, /TeamProject\/(.+)$/.exec(token)?.[1]),
        ),
      );
    }
    if (path === '_apis/projects') return collection(projects.map(({ id, name }) => ({ id, name, state: 'wellFormed' })));
    const project = /^_apis\/projects\/([^/]+)$/.exec(path);
    if (project) {
      const found = projectOf(project[1]!);
      if (!found) return { status: 404, body: null };
      return json({
        id: found.id,
        name: found.name,
        ...(url.searchParams.get('includeCapabilities') === 'true' && { capabilities: { processTemplate: found.process } }),
      });
    }
    // Every team, in every project the person can see.
    if (path === '_apis/teams') {
      return collection(
        projects.flatMap((project) => (teams[project.id] ?? []).map(({ id, name }) => ({ id, name, projectId: project.id, projectName: project.name }))),
      );
    }
    const process = /^_apis\/work\/processes\/(.+)$/.exec(path);
    if (process) {
      return process[1] === TAILSPIN_PROCESS
        ? json({ typeId: TAILSPIN_PROCESS, name: 'Tailspin Scrum', parentProcessTypeId: SCRUM })
        : { status: 404, body: null };
    }
    if (path === '_apis/wit/fields') {
      return collection([
        { referenceName: 'System.Id', name: 'ID', type: 'integer', readOnly: true },
        { referenceName: 'System.Title', name: 'Title', type: 'string' },
        { referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints', name: 'Story Points', type: 'double' },
        { referenceName: 'Custom.Points', name: 'Points', type: 'integer' },
        { referenceName: 'Custom.Old', name: 'Old', type: 'double', isDeleted: true },
      ]);
    }

    if (path === '_apis/wit/wiql' && method === 'POST') {
      let matcher: ReturnType<typeof wiqlMatcher>;
      try {
        matcher = wiqlMatcher(String(body.query));
      } catch (error) {
        return failure(400, `TF51006: ${(error as Error).message}`);
      }
      const top = Number(url.searchParams.get('$top') ?? 20000);
      const found = [...items.values()]
        .filter(matcher.matches)
        .sort((a, b) => String(b.fields['System.ChangedDate']).localeCompare(String(a.fields['System.ChangedDate'])))
        .slice(0, top);
      return json({ workItems: found.map((item) => ({ id: item.id })) });
    }
    if (path === '_apis/wit/workItems' && method === 'GET') {
      const fields = (url.searchParams.get('fields') ?? '').split(',').filter(Boolean);
      const unknown = fields.find((field) => settings.unknownFields.has(field));
      if (unknown) return failure(400, `TF51535: Cannot find field ${unknown}.`);
      const ids = (url.searchParams.get('ids') ?? '').split(',').map(Number);
      return collection(
        ids.map((id) => {
          const item = items.get(id);
          if (!item) return null;
          return { id, rev: item.rev, fields: Object.fromEntries(fields.flatMap((field) => (field in item.fields ? [[field, item.fields[field]]] : []))) };
        }),
      );
    }
    const update = /^_apis\/wit\/workItems\/(\d+)$/.exec(path);
    if (update && method === 'PATCH') {
      const item = items.get(Number(update[1]));
      if (!item) return failure(404, `TF401232: Work item ${update[1]} does not exist.`);
      const allowed = TYPES[projectOf(String(item.fields['System.TeamProject']))!.id]![String(item.fields['System.WorkItemType'])]!.fields;
      for (const operation of body as { op: string; path: string; value: unknown }[]) {
        assert.equal(operation.op, 'add');
        const field = operation.path.replace(/^\/fields\//, '');
        if (field.startsWith('Microsoft.VSTS.Scheduling') || field.startsWith('Custom.')) {
          if (!allowed.includes(field)) return failure(400, `TF51535: Cannot find field ${field}.`);
        }
        item.fields[field] = operation.value;
      }
      item.rev += 1;
      item.fields['System.ChangedDate'] = changed();
      return json({ id: item.id, rev: item.rev, fields: item.fields });
    }

    // Everything else is about one project, named or by id.
    const inProject = projectOf(rest[0] ?? '');
    if (!inProject) return failure(404, 'TF200016: The following project does not exist.');
    const within = rest.slice(1).join('/');
    if (within === '_apis/wit/workItemTypes') {
      return collection(
        Object.entries(TYPES[inProject.id]!).map(([name, type]) => ({
          name,
          states: type.states.map(([state, category]) => ({ name: state, category, color: '000000' })),
          fields: ['System.Title', 'System.Description', ...type.fields].map((referenceName) => ({ referenceName, name: referenceName })),
        })),
      );
    }
    if (within === '_apis/wit/workItemTypeCategories') {
      return collection(
        CATEGORIES[inProject.id]!.map((category) => ({
          referenceName: category.referenceName,
          name: category.referenceName,
          defaultWorkItemType: { name: category.default },
          workItemTypes: category.types.map((name) => ({ name })),
        })),
      );
    }
    if (within === '_apis/wit/tags') return collection(tags[inProject.id]!.map((name, index) => ({ id: `tag-${index}`, name })));
    if (within === '_apis/wit/classificationNodes') {
      const node = (name: string, path: string, children: unknown[] = []) => ({ name, path, structureType: 'area', hasChildren: children.length > 0, children });
      return collection([
        inProject.id === FABRIKAM
          ? node('Fabrikam', '\\Fabrikam\\Area', [node('Web', '\\Fabrikam\\Area\\Web'), node('Mobile', '\\Fabrikam\\Area\\Mobile')])
          : node('Tailspin', '\\Tailspin\\Area'),
        { name: inProject.name, path: `\\${inProject.name}\\Iteration`, structureType: 'iteration', hasChildren: false },
      ]);
    }
    const create = /^_apis\/wit\/workItems\/\$(.+)$/.exec(within);
    if (create && method === 'POST') {
      const type = create[1]!;
      if (!TYPES[inProject.id]![type]) return failure(400, `TF401326: Invalid work item type ${type}.`);
      const fields: Record<string, unknown> = {};
      for (const operation of body as { path: string; value: unknown }[]) fields[operation.path.replace(/^\/fields\//, '')] = operation.value;
      if (fields['System.AssignedTo']) {
        const known = Object.keys(PEOPLE).find((key) => PEOPLE[key as Person].email === fields['System.AssignedTo']) as Person | undefined;
        if (!known) return failure(400, `The identity value '${String(fields['System.AssignedTo'])}' for field 'Assigned To' is an unknown identity.`);
        fields['System.AssignedTo'] = person(known);
      }
      const id = nextId++;
      add(id, inProject.name, type, String(fields['System.Title']), fields);
      return json({ id, rev: 1, fields: items.get(id)!.fields });
    }
    const comment = /^_apis\/wit\/workItems\/(\d+)\/comments(?:\/(\d+))?$/.exec(within);
    if (comment) {
      const workItem = Number(comment[1]);
      if (method === 'POST') {
        const id = comments.size + 1;
        comments.set(id, { workItem, text: body.text });
        return json({ id, text: body.text });
      }
      const found = comments.get(Number(comment[2]));
      if (!found) return failure(404, 'TF401320: The comment does not exist.');
      found.text = body.text;
      return json({ id: Number(comment[2]), text: body.text });
    }

    // A team's settings.
    const team = (teams[inProject.id] ?? []).find((each) => each.id === rest[1]);
    if (!team) return failure(404, 'The team does not exist.');
    const teamPath = rest.slice(2).join('/');
    if (teamPath === '_apis/work/teamsettings/teamFieldValues') {
      return json({ field: { referenceName: 'System.AreaPath' }, defaultValue: team.default, values: team.areas });
    }
    if (teamPath === '_apis/work/teamSettings') return json({ backlogIteration: { id: 'root', name: inProject.name, path: inProject.name } });
    if (inProject.id !== FABRIKAM) return collection([]);
    if (teamPath === '_apis/work/teamsettings/iterations') return collection(iterations);
    const oneIteration = /^_apis\/work\/teamsettings\/iterations\/([^/]+)(\/workItems)?$/.exec(teamPath);
    if (oneIteration) {
      const found = iterations.find((each) => each.id === oneIteration[1]);
      if (!found) return { status: 404, body: null };
      if (!oneIteration[2]) return json(found);
      const inIteration = [...items.values()].filter(
        (item) =>
          item.fields['System.IterationPath'] === found.path &&
          team.areas.some((areaPath) => String(item.fields['System.AreaPath']).startsWith(areaPath.value)),
      );
      return json({
        workItemRelations: inIteration.map((item) => ({
          rel: item.fields['System.WorkItemType'] === 'Task' ? 'System.LinkTypes.Hierarchy-Forward' : null,
          source: item.fields['System.WorkItemType'] === 'Task' ? { id: 101 } : null,
          target: { id: item.id },
        })),
      });
    }
    return failure(404, `Not found: ${url.pathname}`);
  }

  /** Who signs in with this Authorization header: a personal access token, or an access token from Microsoft. */
  const whoIs = (authorization: string | undefined): Person | null => {
    if (authorization?.startsWith('Basic ')) {
      const token = Buffer.from(authorization.slice(6), 'base64').toString().split(':')[1];
      return ({ 'pat-owner': 'owner', 'pat-member': 'member', 'pat-nobody': 'nobody' } as Record<string, Person>)[token ?? ''] ?? null;
    }
    if (authorization?.startsWith('Bearer ')) return accessTokens.get(authorization.slice(7)) ?? null;
    return null;
  };

  // The SDK's requests go to the local server, saying which host they were for.
  mock.method(https, 'request', (options: https.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    const { agent: _agent, ...rest } = options;
    return http.request(
      {
        ...rest,
        protocol: 'http:',
        host: '127.0.0.1',
        hostname: '127.0.0.1',
        port,
        headers: { ...rest.headers, 'x-pretend-host': String(options.host ?? options.hostname) },
      },
      callback,
    );
  });

  const jwt = (claims: object) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return [part({ alg: 'RS256', typ: 'JWT' }), part(claims), 'signature'].join('.');
  };
  // Microsoft Entra ID, which MSAL asks with fetch.
  const realFetch = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.host !== 'login.microsoftonline.com') return realFetch(input, init);
    if (url.pathname === '/common/discovery/instance') {
      return Response.json({
        tenant_discovery_endpoint: 'https://login.microsoftonline.com/organizations/v2.0/.well-known/openid-configuration',
        'api-version': '1.1',
        metadata: [{ preferred_network: 'login.microsoftonline.com', preferred_cache: 'login.windows.net', aliases: ['login.microsoftonline.com'] }],
      });
    }
    if (url.pathname.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        authorization_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
        token_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token',
        end_session_endpoint: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/logout',
        issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
        jwks_uri: 'https://login.microsoftonline.com/organizations/discovery/v2.0/keys',
      });
    }
    if (url.pathname.endsWith('/oauth2/v2.0/token')) {
      tokenRequests += 1;
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get('client_id'), 'microsoft-client-id');
      assert.equal(form.get('client_secret'), 'microsoft-client-secret');
      assert.match(form.get('scope') ?? '', /499b84ac-1321-427f-aa17-267ca6975798\/\.default/);
      let who: Person | undefined;
      if (form.get('grant_type') === 'authorization_code') {
        if (form.get('code') !== 'entra-code' || !form.get('code_verifier')) {
          return Response.json({ error: 'invalid_grant', error_description: 'AADSTS70000: The code is not valid.' }, { status: 400 });
        }
        who = settings.signingIn;
      } else {
        who = refreshTokens.get(form.get('refresh_token') ?? '');
        if (!who || settings.refreshRefused) {
          return Response.json(
            { error: 'invalid_grant', error_description: 'AADSTS50173: The provided grant has expired due to it being revoked.', error_codes: [50173] },
            { status: 400 },
          );
        }
      }
      issued += 1;
      const access = `entra-access-${who}-${issued}`;
      const refresh = `entra-refresh-${who}-${issued}`;
      accessTokens.set(access, who);
      refreshTokens.set(refresh, who);
      const now = Math.floor(Date.now() / 1000);
      const oid = PEOPLE[who].id;
      const tenant = 'tenant-contoso';
      return Response.json({
        token_type: 'Bearer',
        scope: '499b84ac-1321-427f-aa17-267ca6975798/user_impersonation',
        expires_in: settings.accessLifetimeSeconds,
        ext_expires_in: settings.accessLifetimeSeconds,
        access_token: access,
        refresh_token: refresh,
        id_token: jwt({
          ver: '2.0',
          iss: `https://login.microsoftonline.com/${tenant}/v2.0`,
          aud: 'microsoft-client-id',
          iat: now,
          nbf: now,
          exp: now + 3600,
          tid: tenant,
          oid,
          sub: `sub-${oid}`,
          name: PEOPLE[who].name,
          preferred_username: PEOPLE[who].email,
        }),
        client_info: Buffer.from(JSON.stringify({ uid: oid, utid: tenant })).toString('base64url'),
      });
    }
    return new Response('', { status: 404 });
  });

  return {
    requests,
    settings,
    items,
    comments,
    tags,
    answerAzure,
    whoIs,
    tokenRequests: () => tokenRequests,
  };
}

// The local server the SDK's requests reach, answered by whichever pretend Azure DevOps the test made.
let current: ReturnType<typeof pretendAzure> | undefined;
const server = http.createServer((request, response) => {
  let raw = '';
  request.on('data', (chunk) => (raw += chunk));
  request.on('end', () => {
    const host = String(request.headers['x-pretend-host']);
    const url = new URL(request.url!, `https://${host}`);
    const recorded: Request = {
      method: request.method!,
      host,
      path: url.pathname,
      url,
      person: current!.whoIs(request.headers.authorization),
      body: raw ? JSON.parse(raw) : undefined,
    };
    current!.requests.push(recorded);
    const { status, body } = current!.answerAzure(recorded);
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(body === null ? '' : JSON.stringify(body));
  });
});
before(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

function pretend() {
  current = pretendAzure((server.address() as AddressInfo).port);
  return current;
}

afterEach(() => mock.restoreAll());

// ── Helpers ─────────────────────────────────────────────────────────────────

const connect = (call: Visitor, token = 'pat-owner', project?: string) =>
  call('PUT', '/api/trackers/azure', { organization: 'contoso', token, ...(project !== undefined && { project }) });
const stored = async () => (await db.execute(sql`select * from tracker_connections where provider = 'azure'`))[0]!;
const outcome = (response: { headers: Record<string, unknown> }) =>
  new URL(String(response.headers.location), config.PUBLIC_URL).searchParams;
const keys = (issues: { key: string }[]) => issues.map((issue) => issue.key);

/** Starts Connect with Azure DevOps and comes back from Microsoft signed in, at the choice of organisation and project. */
async function signIn(call: Visitor) {
  const started = await call('POST', '/api/trackers/azure/oauth');
  assert.equal(started.statusCode, 200, started.body);
  const url = new URL(started.json().url as string);
  const state = url.searchParams.get('state')!;
  const back = await call('GET', `/api/trackers/azure/oauth/callback?${new URLSearchParams({ code: 'entra-code', state })}`);
  return { url, state, back, pending: outcome(back).get('pending') };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('connecting Azure DevOps with a personal access token', () => {
  test('a Project Collection Administrator connects the whole organisation, checked first and stored encrypted', async () => {
    const { requests } = pretend();
    const { owner, member } = await organisationWithMember(selfHosted);

    assert.equal((await connect(member)).statusCode, 403);
    assert.equal((await connect(owner, 'wrong')).statusCode, 400);
    assert.equal((await owner('PUT', '/api/trackers/azure', { token: 'pat-owner' })).statusCode, 400);
    // Azure DevOps Server is not Azure DevOps Services.
    const server = await owner('PUT', '/api/trackers/azure', { organization: 'https://tfs.example.com/tfs/DefaultCollection', token: 'pat-owner' });
    assert.equal(server.statusCode, 400);
    assert.match(server.json().message, /Azure DevOps Server, on your own servers, is not supported yet/);

    const connected = await connect(owner);
    assert.equal(connected.statusCode, 200, connected.body);
    assert.deepEqual(connected.json(), { provider: 'azure', label: 'contoso' });
    // Asked with the token's own owner whether they administer the organisation.
    assert.ok(requests.some((request) => request.path.startsWith('/contoso/_apis/permissions/3e65f728') && request.person === 'owner'));
    const row = await stored();
    assert.equal(row.method, 'token');
    assert.equal(row.site_url, ORG);
    assert.equal(row.project_scope, null);
    assert.ok(!String(row.encrypted_token).includes('pat-owner'));

    // Each project, and each of its teams after it.
    assert.deepEqual((await member('GET', '/api/trackers/azure/projects')).json(), [
      { id: FABRIKAM, name: 'Fabrikam' },
      { id: `${FABRIKAM}/${FABRIKAM_TEAM}`, name: 'Fabrikam / Fabrikam Team' },
      { id: `${FABRIKAM}/${WEB_TEAM}`, name: 'Fabrikam / Web' },
      { id: TAILSPIN, name: 'Tailspin' },
      { id: `${TAILSPIN}/${TAILSPIN_TEAM}`, name: 'Tailspin / Tailspin Team' },
    ]);
    // The teams of every project are asked for at once, not project by project.
    assert.equal(requests.filter((request) => request.method === 'GET' && request.path.endsWith('/teams')).length, 1);
  });

  test('a Project Administrator connects only their own project, and the connection reaches nothing else', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    // Connected to the whole organisation before, with action items going to Fabrikam.
    await connect(owner);
    await db.execute(
      sql`update tracker_connections set action_destination = ${JSON.stringify({ projectId: FABRIKAM, projectName: 'Fabrikam' })}::jsonb where provider = 'azure'`,
    );

    const whole = await connect(owner, 'pat-member');
    assert.equal(whole.statusCode, 403);
    assert.match(whole.json().message, /Only a Project Collection Administrator can connect all of contoso/);
    const other = await connect(owner, 'pat-member', 'Fabrikam');
    assert.equal(other.statusCode, 403);
    assert.match(other.json().message, /You do not administer a project called Fabrikam in contoso/);

    const connected = await connect(owner, 'pat-member', 'tailspin');
    assert.deepEqual(connected.json(), { provider: 'azure', label: 'contoso / Tailspin' });
    assert.deepEqual((await stored()).project_scope, { id: TAILSPIN, name: 'Tailspin' });
    // Where action items went may be outside the project now, so it is chosen again.
    assert.equal((await stored()).action_destination, null);
    assert.deepEqual((await owner('GET', '/api/trackers/azure/projects')).json(), [
      { id: TAILSPIN, name: 'Tailspin' },
      { id: `${TAILSPIN}/${TAILSPIN_TEAM}`, name: 'Tailspin / Tailspin Team' },
    ]);
    // Fabrikam's work items cannot be listed, imported or changed through it.
    assert.equal((await owner('GET', `/api/trackers/azure/issues?project=${FABRIKAM}`)).statusCode, 400);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    await owner('POST', `/api/planning/sessions/${id}/import`, { provider: 'azure', issueIds: ['101', '201'] });
    const state = (await owner('GET', `/api/planning/sessions/${id}`)).json() as PlanningState;
    assert.deepEqual(state.stories.map((story) => story.externalKey), ['#201']);
  });

  test('someone who administers nothing in the organisation cannot connect it', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    const refused = await connect(owner, 'pat-nobody');
    assert.equal(refused.statusCode, 403);
    assert.match(refused.json().message, /You do not administer contoso or any of its projects/);
    assert.equal((await db.execute(sql`select * from tracker_connections`)).length, 0);
  });

  test('an organisation is its name or its address', () => {
    for (const typed of ['contoso', 'dev.azure.com/contoso', 'https://dev.azure.com/contoso/', 'https://dev.azure.com/contoso/Fabrikam/_boards', 'contoso.visualstudio.com', 'https://contoso.visualstudio.com/Fabrikam']) {
      assert.deepEqual(normaliseAzureOrganization(typed), { name: 'contoso', url: ORG }, typed);
    }
    for (const typed of ['https://tfs.example.com/tfs/DefaultCollection', 'http://dev.azure.com/contoso', 'https://dev.azure.com:8443/contoso', 'https://evil.example/dev.azure.com/contoso', 'two words', '']) {
      assert.equal(normaliseAzureOrganization(typed), undefined, typed);
    }
  });
});

describe('connecting Azure DevOps with Microsoft Entra ID', () => {
  test('a Project Collection Administrator signs in, chooses the organisation, and connects all of it', async () => {
    const { requests } = pretend();
    const { owner, member } = await organisationWithMember(selfHosted);
    assert.ok(((await owner('GET', '/api/trackers/options')).json().oauth as string[]).includes('azure'));
    assert.equal((await member('POST', '/api/trackers/azure/oauth')).statusCode, 403);

    const { url, back, pending } = await signIn(owner);
    // Signing in with the Microsoft app, for Azure DevOps, with a proof key.
    assert.equal(url.origin + url.pathname, 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize');
    assert.equal(url.searchParams.get('client_id'), 'microsoft-client-id');
    assert.equal(url.searchParams.get('redirect_uri'), `${config.PUBLIC_URL}/api/trackers/azure/oauth/callback`);
    assert.match(url.searchParams.get('scope')!, /499b84ac-1321-427f-aa17-267ca6975798\/\.default/);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(outcome(back).get('tracker'), 'choose_site');

    // The organisations the person is a member of; in each, what they administer.
    const sites = (await owner('GET', `/api/trackers/azure/oauth/sites?pending=${pending}`)).json();
    assert.deepEqual(sites, [
      { id: 'contoso', name: 'contoso', url: ORG },
      { id: 'northwind', name: 'northwind', url: 'https://dev.azure.com/northwind' },
    ]);
    const choices = (await owner('GET', `/api/trackers/azure/oauth/projects?pending=${pending}&organization=contoso`)).json();
    assert.deepEqual(choices, { all: true, projects: [{ id: FABRIKAM, name: 'Fabrikam' }, { id: TAILSPIN, name: 'Tailspin' }] });
    // Only the person who signed in can finish it.
    assert.equal((await member('GET', `/api/trackers/azure/oauth/projects?pending=${pending}&organization=contoso`)).statusCode, 403);

    const finished = await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'contoso', projectId: null });
    assert.equal(finished.statusCode, 200, finished.body);
    assert.deepEqual(finished.json(), { provider: 'azure', label: 'contoso' });
    const row = await stored();
    assert.equal(row.method, 'oauth');
    assert.equal(row.oauth_write, true);
    assert.ok(row.encrypted_refresh_token);
    assert.ok(!String(row.encrypted_refresh_token).includes('entra-refresh'));
    // The sign-in is used up.
    assert.equal((await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'contoso', projectId: null })).statusCode, 404);
    // Azure DevOps is asked with the bearer token Microsoft gave.
    assert.equal((await member('GET', '/api/trackers/azure/projects')).statusCode, 200);
    assert.equal(requests.at(-1)!.person, 'owner');
  });

  test('a Project Administrator is only offered their project, and cannot connect more', async () => {
    const { settings } = pretend();
    settings.signingIn = 'member';
    const { owner } = await organisationWithMember(selfHosted);
    const { pending } = await signIn(owner);
    const choices = (await owner('GET', `/api/trackers/azure/oauth/projects?pending=${pending}&organization=contoso`)).json();
    assert.deepEqual(choices, { all: false, projects: [{ id: TAILSPIN, name: 'Tailspin' }] });
    // Asking for more than they administer is refused, checked again with their own sign-in.
    for (const projectId of [null, FABRIKAM]) {
      const refused = await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'contoso', projectId });
      assert.equal(refused.statusCode, 403, String(projectId));
    }
    assert.equal((await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'elsewhere', projectId: TAILSPIN })).statusCode, 400);
    const finished = await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'contoso', projectId: TAILSPIN });
    assert.deepEqual(finished.json(), { provider: 'azure', label: 'contoso / Tailspin' });
    assert.deepEqual((await stored()).project_scope, { id: TAILSPIN, name: 'Tailspin' });
  });

  test('someone who administers nothing, or is in no organisation, connects nothing', async () => {
    const { settings } = pretend();
    settings.signingIn = 'nobody';
    settings.organizations.nobody = ['contoso'];
    const { owner } = await organisationWithMember(selfHosted);
    const { pending } = await signIn(owner);
    const refused = await owner('GET', `/api/trackers/azure/oauth/projects?pending=${pending}&organization=contoso`);
    assert.equal(refused.statusCode, 403);
    assert.match(refused.json().message, /You do not administer contoso or any of its projects/);

    settings.organizations.nobody = [];
    assert.equal(outcome((await signIn(owner)).back).get('tracker'), 'no_site');
    assert.equal((await db.execute(sql`select * from tracker_connections`)).length, 0);
  });

  test('a state used twice, another person’s, or a cancelled sign-in connects nothing', async () => {
    pretend();
    const { owner, member } = await organisationWithMember(selfHosted);
    const { state } = await signIn(owner);
    const again = await owner('GET', `/api/trackers/azure/oauth/callback?${new URLSearchParams({ code: 'entra-code', state })}`);
    assert.equal(outcome(again).get('tracker'), 'failed');
    const started = new URL((await owner('POST', '/api/trackers/azure/oauth')).json().url as string).searchParams.get('state')!;
    const theirs = await member('GET', `/api/trackers/azure/oauth/callback?${new URLSearchParams({ code: 'entra-code', state: started })}`);
    assert.equal(outcome(theirs).get('tracker'), 'failed');
    const next = new URL((await owner('POST', '/api/trackers/azure/oauth')).json().url as string).searchParams.get('state')!;
    const cancelled = await owner('GET', `/api/trackers/azure/oauth/callback?${new URLSearchParams({ error: 'access_denied', state: next })}`);
    assert.equal(outcome(cancelled).get('tracker'), 'cancelled');
    const bad = new URL((await owner('POST', '/api/trackers/azure/oauth')).json().url as string).searchParams.get('state')!;
    const wrongCode = await owner('GET', `/api/trackers/azure/oauth/callback?${new URLSearchParams({ code: 'stolen', state: bad })}`);
    assert.equal(outcome(wrongCode).get('tracker'), 'failed');
  });

  test('the access token is renewed before it runs out, once for requests made together', async () => {
    const pretendService = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    const { pending } = await signIn(owner);
    await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'contoso', projectId: null });
    const before = pretendService.tokenRequests();
    const first = await stored();
    await db.execute(sql`update tracker_connections set expires_at = now() + interval '1 minute' where provider = 'azure'`);
    const answers = await Promise.all([1, 2, 3].map(() => owner('GET', '/api/trackers/azure/projects')));
    assert.deepEqual(answers.map((answer) => answer.statusCode), [200, 200, 200]);
    assert.equal(pretendService.tokenRequests() - before, 1);
    const renewed = await stored();
    assert.notEqual(renewed.encrypted_token, first.encrypted_token);
    assert.ok(new Date(String(renewed.expires_at)).getTime() > Date.now() + 30 * 60_000);
  });

  test('a sign-in Microsoft no longer accepts (consent taken back, or expired) asks to connect again', async () => {
    const { settings } = pretend();
    const { owner, member } = await organisationWithMember(selfHosted);
    const { pending } = await signIn(owner);
    await owner('POST', '/api/trackers/azure/oauth/site', { pending, organization: 'contoso', projectId: null });
    settings.refreshRefused = true;
    await db.execute(sql`update tracker_connections set expires_at = now() where provider = 'azure'`);
    const refused = await member('GET', '/api/trackers/azure/projects');
    assert.equal(refused.statusCode, 409);
    assert.match(refused.json().message, /Azure DevOps no longer accepts the saved details/);

    // Connecting again works, and the connection is used as before.
    settings.refreshRefused = false;
    const again = await signIn(owner);
    await owner('POST', '/api/trackers/azure/oauth/site', { pending: again.pending, organization: 'contoso', projectId: null });
    assert.equal((await member('GET', '/api/trackers/azure/projects')).statusCode, 200);
    assert.equal((await db.execute(sql`select * from tracker_connections`)).length, 1);
  });

  test('the instance settings show the redirect address to add to the Microsoft app', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    const view = (await owner('GET', '/api/instance/settings')).json();
    assert.deepEqual(view.redirectUrls.azure, [`${config.PUBLIC_URL}/api/trackers/azure/oauth/callback`]);
  });
});

describe('importing work items from Azure DevOps', () => {
  const list = async (call: Visitor, query: string, project = FABRIKAM) => {
    const response = await call('GET', `/api/trackers/azure/issues?project=${project}${query}`);
    assert.equal(response.statusCode, 200, response.body);
    return keys(response.json());
  };

  test('unfinished backlog items and bugs, narrowed by team, area path, iteration, state, text and WIQL', async () => {
    pretend();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);

    // Not closed or removed, and not tasks; the latest changed first.
    assert.deepEqual(await list(member, ''), ['#111', '#110', '#103', '#102', '#101']);
    // A team is its area paths.
    assert.deepEqual(await list(member, '', `${FABRIKAM}/${WEB_TEAM}`), ['#110', '#103', '#101']);
    assert.deepEqual(await list(member, `&area=${encodeURIComponent('Fabrikam\\Mobile')}`), ['#111']);
    assert.deepEqual(await list(member, `&sprint=${sprintId(WEB_TEAM, 4)}`), ['#111', '#103', '#101']);
    assert.deepEqual(await list(member, '&sprint=backlog'), ['#102']);
    assert.deepEqual(await list(member, '&status=New'), ['#102']);
    assert.deepEqual(await list(member, '&search=dark'), ['#101']);
    assert.deepEqual(await list(member, '&search=%23102'), ['#102']);
    // WIQL conditions, or a whole query, which can also find tasks.
    assert.deepEqual(await list(member, `&wiql=${encodeURIComponent("[System.Tags] CONTAINS 'ui'")}`), ['#101']);
    const whole = "SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] = 'Task' ORDER BY [System.Id]";
    assert.deepEqual(await list(member, `&wiql=${encodeURIComponent(whole)}`), ['#104']);
    // WIQL that reaches beyond the project finds nothing outside it.
    assert.deepEqual(await list(member, `&wiql=${encodeURIComponent('[System.Id] = 201) OR ([System.Id] = 201')}`), []);
    const broken = await member('GET', `/api/trackers/azure/issues?project=${FABRIKAM}&wiql=${encodeURIComponent('nonsense here')}`);
    assert.equal(broken.statusCode, 400);
    assert.match(broken.json().message, /^Azure DevOps would not run that WIQL: /);

    const [found] = (await member('GET', `/api/trackers/azure/issues?project=${FABRIKAM}&search=reset`)).json();
    assert.deepEqual(found, { id: '102', key: '#102', title: 'Password reset', url: `${ORG}/Fabrikam/_workitems/edit/102` });
    for (const query of ['&jql=x', '&label=ui', '&sprint=nonsense']) {
      assert.equal((await member('GET', `/api/trackers/azure/issues?project=${FABRIKAM}${query}`)).statusCode, 400, query);
    }
    assert.equal((await member('GET', '/api/trackers/azure/issues?project=not-a-project')).statusCode, 400);
  });

  test('the filters are the current and next iteration, the states and the area paths', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    assert.deepEqual((await owner('GET', `/api/trackers/azure/issue-filters?project=${FABRIKAM}/${WEB_TEAM}`)).json(), {
      sprints: { current: { id: sprintId(WEB_TEAM, 4), name: 'Sprint 4' }, next: { id: sprintId(WEB_TEAM, 5), name: 'Sprint 5' } },
      statuses: [
        { id: 'Active', name: 'Active' },
        { id: 'New', name: 'New' },
        { id: 'Resolved', name: 'Resolved' },
      ],
      areas: ['Fabrikam', 'Fabrikam\\Web', 'Fabrikam\\Mobile'],
    });
  });

  test('imported stories have the description as Markdown, the type, state, tags and assignee', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const imported = await owner('POST', `/api/planning/sessions/${id}/import`, { provider: 'azure', issueIds: ['101', '999'] });
    assert.ok(imported.statusCode < 300, imported.body);
    const state = (await owner('GET', `/api/planning/sessions/${id}`)).json() as PlanningState;
    assert.deepEqual(
      state.stories.map((story) => [story.externalKey, story.title, story.externalUrl, story.source]),
      [['#101', 'Dark mode', `${ORG}/Fabrikam/_workitems/edit/101`, 'azure']],
    );
    assert.deepEqual(state.currentStoryDetails && { ...state.currentStoryDetails, refreshedAt: null }, {
      description: 'Make it **dark**\\.\n\n- At night',
      issueType: 'User Story',
      status: 'Active',
      labels: ['ui', 'web'],
      assignee: 'Ben Member',
      refreshedAt: null,
    });
  });
});

/** A planning session with these work items imported, the first being estimated, with a deck of numbers and a size. */
async function sessionWith(call: Visitor, issueIds: string[], teamId?: string) {
  const cards = ['3', '5', '8', 'M'];
  const id = (await call('POST', '/api/planning/sessions', { name: 'Sprint 12', cards, ...(teamId && { teamId }) })).json().id as string;
  const imported = await call('POST', `/api/planning/sessions/${id}/import`, { provider: 'azure', issueIds });
  assert.ok(imported.statusCode < 300, imported.body);
  return `/api/planning/sessions/${id}`;
}
const storiesOf = async (call: Visitor, session: string) => ((await call('GET', session)).json() as PlanningState).stories;

describe('estimates sent to Azure DevOps', () => {
  test("into the field the project's process keeps them in: Story Points (Agile), Effort (from Scrum)", async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    await owner('PUT', '/api/trackers/azure/write-back', { mode: 'manual' });
    const session = await sessionWith(owner, ['102', '201', '104']);

    await owner('POST', `${session}/estimate`, { value: '8' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 1, failed: 0 });
    assert.equal(items.get(102)!.fields['Microsoft.VSTS.Scheduling.StoryPoints'], 8);

    const stories = await storiesOf(owner, session);
    await owner('POST', `${session}/current-story`, { storyId: stories[1]!.id });
    await owner('POST', `${session}/estimate`, { value: '5' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 1, failed: 0 });
    // Tailspin's process is made from Scrum, which keeps it in Effort.
    assert.equal(items.get(201)!.fields['Microsoft.VSTS.Scheduling.Effort'], 5);

    // A task has no Story Points, and the field takes numbers only.
    await owner('POST', `${session}/current-story`, { storyId: stories[2]!.id });
    await owner('POST', `${session}/estimate`, { value: '3' });
    await owner('POST', `${session}/estimates/send`);
    assert.match((await storiesOf(owner, session))[2]!.estimateError!, /#104 is a Task, which has no Story Points in Azure DevOps/);
    await owner('POST', `${session}/current-story`, { storyId: stories[0]!.id });
    await owner('POST', `${session}/estimate`, { value: 'M' });
    await owner('POST', `${session}/estimates/send`);
    assert.match((await storiesOf(owner, session))[0]!.estimateError!, /Story Points in Azure DevOps is a number, so M cannot be stored on #102/);
  });

  test('an owner can choose another number field instead, which connecting another organisation clears', async () => {
    const { items } = pretend();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    await owner('PUT', '/api/trackers/azure/write-back', { mode: 'manual' });

    const fields = (await owner('GET', '/api/trackers/azure/estimate-fields')).json();
    assert.deepEqual(fields, [
      { referenceName: 'Custom.Points', name: 'Points' },
      { referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints', name: 'Story Points' },
    ]);
    assert.equal((await member('PUT', '/api/trackers/azure/estimate-field', { field: 'Custom.Points' })).statusCode, 403);
    assert.equal((await owner('PUT', '/api/trackers/azure/estimate-field', { field: 'System.Title' })).statusCode, 400);
    const chosen = await owner('PUT', '/api/trackers/azure/estimate-field', { field: 'Custom.Points' });
    assert.deepEqual(chosen.json(), { azureEstimateField: { referenceName: 'Custom.Points', name: 'Points' } });
    assert.deepEqual((await owner('GET', '/api/trackers/write-back')).json()[0].azureEstimateField, { referenceName: 'Custom.Points', name: 'Points' });

    const session = await sessionWith(owner, ['101']);
    await owner('POST', `${session}/estimate`, { value: '3' });
    assert.deepEqual((await owner('POST', `${session}/estimates/send`)).json(), { sent: 1, failed: 0 });
    assert.equal(items.get(101)!.fields['Custom.Points'], 3);
    assert.equal(items.get(101)!.fields['Microsoft.VSTS.Scheduling.StoryPoints'], 5);

    // The same organisation keeps the field; connecting only a project of it is the same organisation too.
    await connect(owner);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].azureEstimateField.name, 'Points');
    // The field, and where action items went, belonged to the organisation connected before.
    await db.execute(
      sql`update tracker_connections set site_url = 'https://dev.azure.com/northwind', action_destination = ${JSON.stringify({ projectId: FABRIKAM, projectName: 'Fabrikam' })}::jsonb where provider = 'azure'`,
    );
    await connect(owner);
    assert.equal((await owner('GET', '/api/trackers/write-back')).json()[0].azureEstimateField, null);
    assert.equal((await stored()).action_destination, null);
  });
});

const syncOf = async (call: Visitor, story: string) => (await call('GET', `${story}/tracker`)).json() as StorySync;
const sendStory = async (call: Visitor, story: string) => {
  const response = await call('POST', `${story}/send`);
  assert.equal(response.statusCode, 200, response.body);
  return response.json() as StorySync;
};

describe('story edits sent to Azure DevOps', () => {
  test('the title, the description as HTML and the tags are sent', async () => {
    const { items, requests } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const session = await sessionWith(owner, ['101']);
    const story = `${session}/stories/${(await storiesOf(owner, session))[0]!.id}`;

    await owner('POST', `${story}/title`, { title: 'Dark mode everywhere' });
    // As imported, with a paragraph added.
    await owner('POST', `${story}/description`, { description: 'Make it **dark**\\.\n\n- At night\n\nAnd the _emails_ too.' });
    await owner('POST', `${story}/labels`, { labels: ['ui', 'Email'] });
    assert.deepEqual((await syncOf(owner, story)).unsent, ['title', 'description', 'labels']);

    const sent = await sendStory(owner, story);
    assert.equal(sent.error, null);
    assert.deepEqual(sent.unsent, []);
    const fields = items.get(101)!.fields;
    assert.equal(fields['System.Title'], 'Dark mode everywhere');
    // What was not changed keeps its HTML; what was is written as HTML.
    assert.equal(
      fields['System.Description'],
      '<div>Make it <b>dark</b>.</div>\n<ul><li>At night</li></ul>\n<p>And the <i>emails</i> too.</p>',
    );
    // Tags are free text, so a new one is made.
    assert.equal(fields['System.Tags'], 'ui; Email');
    const patch = requests.find((request) => request.method === 'PATCH')!;
    assert.ok((patch.body as { op: string }[]).every((operation) => operation.op === 'add'));
  });

  test("a bug's description is its Repro Steps, read and sent there; one with only a Description keeps that", async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const session = await sessionWith(owner, ['103', '112']);
    const [bug, legacy] = await storiesOf(owner, session);
    const details = async () => ((await owner('GET', session)).json() as PlanningState).currentStoryDetails?.description;
    assert.equal(await details(), 'Open a file and press **Save**\\.');

    const story = `${session}/stories/${bug!.id}`;
    await owner('POST', `${story}/description`, { description: 'Open a file and press **Save**\\.\n\nIt crashes.' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(items.get(103)!.fields['Microsoft.VSTS.TCM.ReproSteps'], '<div>Open a file and press <b>Save</b>.</div>\n<p>It crashes.</p>');
    assert.equal(items.get(103)!.fields['System.Description'], undefined);

    await owner('POST', `${session}/current-story`, { storyId: legacy!.id });
    assert.equal(await details(), 'Old text');
    const other = `${session}/stories/${legacy!.id}`;
    await owner('POST', `${other}/description`, { description: 'New text' });
    assert.equal((await sendStory(owner, other)).error, null);
    assert.equal(items.get(112)!.fields['System.Description'], '<p>New text</p>');
    assert.equal(items.get(112)!.fields['Microsoft.VSTS.TCM.ReproSteps'], undefined);
  });

  test('an organisation without the Repro Steps field at all is read without it', async () => {
    const { settings } = pretend();
    settings.unknownFields.add('Microsoft.VSTS.TCM.ReproSteps');
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const session = await sessionWith(owner, ['101']);
    assert.equal(((await owner('GET', session)).json() as PlanningState).currentStoryDetails?.description, 'Make it **dark**\\.\n\n- At night');
  });

  test('a change made in Azure DevOps since is not written over', async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const session = await sessionWith(owner, ['101']);
    const story = `${session}/stories/${(await storiesOf(owner, session))[0]!.id}`;
    items.get(101)!.fields['System.Title'] = 'Dark theme';
    items.get(101)!.fields['System.ChangedDate'] = '2027-01-01T00:00:00.000Z';
    await owner('POST', `${story}/title`, { title: 'Dark mode everywhere' });
    assert.match((await sendStory(owner, story)).error!, /#101 has changed in Azure DevOps since it was last read here: its title/);
    assert.equal(items.get(101)!.fields['System.Title'], 'Dark theme');
  });

  test("refinement notes are a comment, changed in place when sent again; the criteria are the description's checklist", async () => {
    const { comments, items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const meeting = `/api/refinements/${(await owner('POST', '/api/refinements', { name: 'Backlog refinement' })).json().id}`;
    assert.equal((await owner('POST', `${meeting}/import`, { provider: 'azure', issueIds: ['102'] })).statusCode, 204);
    const state = (await owner('GET', meeting)).json() as RefinementState;
    const story = `${meeting}/stories/${state.stories[0]!.id}`;

    await owner('POST', `${story}/criteria`, { text: 'Works by email' });
    await owner('POST', `${story}/notes`, { notes: 'Check the **expiry**.' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(items.get(102)!.fields['System.Description'], '<h2>Acceptance criteria</h2>\n<ul><li>☐ Works by email</li></ul>');
    // Read back, the checklist is a checklist again.
    assert.equal(htmlToMarkdown(items.get(102)!.fields['System.Description']), '## Acceptance criteria\n\n- [ ] Works by email');
    assert.deepEqual([...comments.values()], [
      { workItem: 102, text: '<p><b>Refinement notes: Backlog refinement</b></p>\n<p>Check the <b>expiry</b>.</p>' },
    ]);

    await owner('POST', `${story}/notes`, { notes: 'Check the expiry, twice.' });
    assert.equal((await sendStory(owner, story)).error, null);
    assert.equal(comments.size, 1);
    assert.match([...comments.values()][0]!.text, /twice/);
  });

  test("a typed-in story is created as the process's backlog item, with its tags, and linked to it", async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12' })).json().id as string;
    const session = `/api/planning/sessions/${id}`;
    await owner('POST', `${session}/stories`, { title: 'Offline mode', description: 'Works on a **train**.' });
    await owner('POST', `${session}/stories`, { title: 'Seat maps' });
    const [first, second] = await storiesOf(owner, session);
    const story = `${session}/stories/${first!.id}`;
    // With no project asked for, and none chosen for the team or the organisation, there are no tags to offer yet.
    const nowhere = await owner('GET', `${story}/labels?provider=azure`);
    assert.equal(nowhere.statusCode, 409);
    assert.equal(nowhere.json().message, 'Choose an Azure DevOps project or team first.');
    // Tags are free text in Azure DevOps.
    assert.deepEqual((await owner('GET', `${story}/labels?provider=azure&project=${FABRIKAM}`)).json(), {
      provider: 'azure',
      labels: ['backend', 'ui', 'web'],
      freeText: true,
    });
    await owner('POST', `${story}/labels`, { labels: ['mobile'] });

    // In a team, the work item goes in the team's area path.
    const created = await owner('POST', `${story}/create-issue`, { provider: 'azure', projectId: `${FABRIKAM}/${WEB_TEAM}` });
    assert.equal(created.statusCode, 200, created.body);
    const made = items.get(300)!;
    assert.deepEqual(
      ['System.WorkItemType', 'System.Title', 'System.Description', 'System.Tags', 'System.AreaPath'].map((field) => made.fields[field]),
      ['User Story', 'Offline mode', '<p>Works on a <b>train</b>.</p>', 'mobile', 'Fabrikam\\Web'],
    );
    const [linked] = await storiesOf(owner, session);
    assert.deepEqual(
      { source: linked!.source, key: linked!.externalKey, url: linked!.externalUrl },
      { source: 'azure', key: '#300', url: `${ORG}/Fabrikam/_workitems/edit/300` },
    );

    // A Scrum project's backlog item is a Product Backlog Item.
    const other = await owner('POST', `${session}/stories/${second!.id}/create-issue`, { provider: 'azure', projectId: TAILSPIN });
    assert.equal(other.statusCode, 200, other.body);
    assert.equal(items.get(301)!.fields['System.WorkItemType'], 'Product Backlog Item');
  });
});

describe('retrospective action items sent to Azure DevOps', () => {
  test('each is a new Task, in the chosen team’s area, assigned to its owner when Azure DevOps knows their address', async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const base = '/api/retrospectives';
    const id = (await owner('POST', base, { name: 'Sprint 12' })).json().id as string;
    for (const from of ['write', 'group', 'vote']) {
      assert.equal((await owner('POST', `${base}/${id}/next`, { from })).statusCode, 204);
    }
    const ownerId = (await owner('GET', '/api/auth/get-session')).json().user.id as string;
    await owner('POST', `${base}/${id}/actions`, { title: 'Fix the flaky build', ownerId });
    await owner('POST', `${base}/${id}/actions`, { title: 'Write it down' });

    const places = (await owner('GET', `${base}/send/azure/projects`)).json() as { id: string }[];
    assert.ok(places.some((place) => place.id === `${FABRIKAM}/${WEB_TEAM}`));
    assert.deepEqual((await owner('GET', `${base}/send/azure/projects/${encodeURIComponent(FABRIKAM)}/issue-types`)).json(), []);
    const chosen = await owner('POST', `${base}/${id}/send-destination`, {
      provider: 'azure',
      destination: { projectId: `${FABRIKAM}/${WEB_TEAM}`, projectName: 'Fabrikam / Web' },
    });
    assert.equal(chosen.statusCode, 204, chosen.body);
    const sent = await owner('POST', `${base}/${id}/send-all`, { provider: 'azure' });
    assert.ok(sent.statusCode < 300, sent.body);

    const made = [...items.values()].filter((item) => item.id >= 300);
    assert.deepEqual(
      made.map((item) => [item.fields['System.WorkItemType'], item.fields['System.Title'], item.fields['System.AreaPath'], (item.fields['System.AssignedTo'] as { uniqueName?: string } | undefined)?.uniqueName]),
      [
        ['Task', 'Fix the flaky build', 'Fabrikam\\Web', 'owner@example.com'],
        ['Task', 'Write it down', 'Fabrikam\\Web', undefined],
      ],
    );
    assert.match(String(made[0]!.fields['System.Description']), /^<p>From the retrospective <a href="http[^"]+">Sprint 12<\/a>\.<\/p>$/);
    const state = (await owner('GET', `${base}/${id}`)).json() as RetrospectiveState;
    assert.deepEqual(state.actions.map((action) => action.sent?.key).sort(), ['#300', '#301']);
  });

  test("a health check's action item is a Task as well, not a backlog item", async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const base = '/api/health-checks';
    const check = (await owner('POST', base, { name: 'Q3 check' })).json().id as string;
    assert.equal((await owner('POST', `${base}/${check}/start`)).statusCode, 204);
    assert.equal((await owner('POST', `${base}/${check}/reveal`)).statusCode, 204);
    const area = (await owner('GET', `${base}/${check}`)).json().areas[0].id as string;
    const added = await owner('POST', `${base}/${check}/areas/${area}/actions`, { title: 'Pair on reviews' });
    assert.ok(added.statusCode < 300, added.body);
    const chosen = await owner('POST', `${base}/${check}/send-destination`, {
      provider: 'azure',
      destination: { projectId: TAILSPIN, projectName: 'Tailspin' },
    });
    assert.equal(chosen.statusCode, 204, chosen.body);
    const sent = await owner('POST', `${base}/${check}/send-all`, { provider: 'azure' });
    assert.equal(sent.statusCode, 204, sent.body);

    const made = items.get(300)!;
    // Tailspin's backlog item would be a Product Backlog Item.
    assert.equal(made.fields['System.WorkItemType'], 'Task');
    assert.equal(made.fields['System.Title'], 'Pair on reviews');
    assert.match(String(made.fields['System.Description']), /^<p>From the health check <a href="http[^"]+\/health-checks\/[^"]+">Q3 check<\/a>\.<\/p>$/);
  });

  test('an owner Azure DevOps does not know leaves the work item unassigned', async () => {
    const { items } = pretend();
    const { owner, memberId } = await organisationWithMember(selfHosted);
    await connect(owner);
    await db.execute(sql`update users set email = 'unknown@example.com' where id = (select user_id from members where id = ${memberId})`);
    const base = '/api/retrospectives';
    const id = (await owner('POST', base, { name: 'Sprint 12' })).json().id as string;
    for (const from of ['write', 'group', 'vote']) await owner('POST', `${base}/${id}/next`, { from });
    const userId = (await db.execute(sql`select user_id from members where id = ${memberId}`))[0]!.user_id as string;
    await owner('POST', `${base}/${id}/actions`, { title: 'Ask the unknown', ownerId: userId });
    await owner('POST', `${base}/${id}/send-destination`, { provider: 'azure', destination: { projectId: FABRIKAM, projectName: 'Fabrikam' } });
    assert.ok((await owner('POST', `${base}/${id}/send-all`, { provider: 'azure' })).statusCode < 300);
    const made = items.get(300)!;
    assert.equal(made.fields['System.Title'], 'Ask the unknown');
    assert.equal(made.fields['System.AssignedTo'], undefined);
    assert.equal(made.fields['System.AreaPath'], 'Fabrikam');
  });
});

describe('stand-ups with Azure DevOps', () => {
  test("each person's work items in an In Progress state, and a team's default narrows them to its area paths", async () => {
    pretend();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connect(owner);
    const userIdOf = async (call: Visitor) => (await call('GET', '/api/auth/get-session')).json().user.id as string;
    const [ownerId, memberId] = [await userIdOf(owner), await userIdOf(member)];

    const issuesFor = async (standup: string) => {
      const state = (await owner('GET', `/api/standups/${standup}/issues`)).json();
      assert.deepEqual(state.problems, []);
      return (userId: string) =>
        state.people.find((person: { userId: string }) => person.userId === userId).issues.map((issue: { key: string }) => issue.key);
    };
    const everywhere = await issuesFor((await owner('POST', '/api/standups', { name: 'Daily' })).json().id);
    // Active (In Progress), not New or Resolved; tasks too, as they are worked on.
    assert.deepEqual(everywhere(memberId), ['#104', '#103', '#101']);
    // Across every project: Committed is In Progress in Tailspin's process.
    assert.deepEqual(everywhere(ownerId), ['#201', '#111']);

    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    for (const userId of [ownerId, memberId]) await owner('PUT', `/api/teams/${team}/members/${userId}`, { role: 'member' });
    const saved = await owner('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: null,
      azure: { projectId: `${FABRIKAM}/${WEB_TEAM}`, projectName: 'Fabrikam / Web' },
    });
    assert.equal(saved.statusCode, 204, saved.body);
    const standup = (await owner('POST', '/api/standups', { name: 'Web daily', teamId: team })).json().id as string;
    const inTeam = await issuesFor(standup);
    assert.deepEqual(inTeam(ownerId), []);
    assert.deepEqual(inTeam(memberId), ['#104', '#103', '#101']);

    const day = standupDayOf(new Date());
    const ticked = await member('POST', `/api/standups/${standup}/issues`, { day, provider: 'azure', issueId: '101', picked: true });
    assert.equal(ticked.statusCode, 204, ticked.body);
    const notMine = await member('POST', `/api/standups/${standup}/issues`, { day, provider: 'azure', issueId: '111', picked: true });
    assert.equal(notMine.statusCode, 404);
  });
});

describe('capacity planning with Azure DevOps', () => {
  /** A team whose Azure DevOps default is this project or team. */
  async function teamIn(call: Visitor, projectId: string, projectName: string) {
    const team = (await call('POST', '/api/teams', { name: 'Web' })).json().id as string;
    const saved = await call('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: null,
      azure: { projectId, projectName },
    });
    assert.equal(saved.statusCode, 204, saved.body);
    return team;
  }

  test("a team's iterations are its sprints, and velocity is the points done in the last three", async () => {
    const { items } = pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    await owner('PUT', '/api/trackers/azure/write-back', { mode: 'manual' });
    const team = await teamIn(owner, `${FABRIKAM}/${WEB_TEAM}`, 'Fabrikam / Web');

    assert.deepEqual((await owner('GET', `/api/capacity/trackers?team=${team}`)).json(), [
      { provider: 'azure', name: 'Azure DevOps', projectName: 'Fabrikam / Web' },
    ]);
    const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=azure`)).json() as SprintListing;
    assert.deepEqual(listing, {
      kind: 'sprints',
      provider: 'azure',
      boardId: null,
      sprints: [
        { id: sprintId(WEB_TEAM, 4), name: 'Sprint 4', state: 'active', startDate: '2026-11-16', endDate: '2026-11-27' },
        { id: sprintId(WEB_TEAM, 5), name: 'Sprint 5', state: 'future', startDate: '2026-11-30', endDate: '2026-12-11' },
      ],
    });

    const sprint = { kind: 'tracker', provider: 'azure', sprintId: sprintId(WEB_TEAM, 4), boardId: null, name: 'Sprint 4', startDate: '2026-11-16', endDate: '2026-11-27' };
    const opened = await owner('POST', '/api/capacity/plans', { teamId: team, sprint });
    assert.equal(opened.statusCode, 200, opened.body);
    const plan = opened.json().id as string;
    const data = (await owner('GET', `/api/capacity/plans/${plan}/tracker`)).json() as CapacityTrackerData;
    // Done only: a removed or resolved story is not, and tasks are part of their story.
    assert.deepEqual(data.closed, [
      { id: sprintId(WEB_TEAM, 3), name: 'Sprint 3', points: 8 },
      { id: sprintId(WEB_TEAM, 2), name: 'Sprint 2', points: 8 },
      { id: sprintId(WEB_TEAM, 1), name: 'Sprint 1', points: 2 },
    ]);
    // In the sprint now: the story (5) and the bug, which has no estimate.
    assert.deepEqual(data.inSprint, { points: 5, issues: 2, unestimated: 1 });

    // Stories of the team's planning session go in the iteration.
    const session = await sessionWith(owner, ['102'], team);
    await owner('POST', `${session}/estimate`, { value: '3' });
    const [story] = await storiesOf(owner, session);
    const sessionId = session.split('/').at(-1)!;
    const added = await owner('POST', `/api/capacity/plans/${plan}/stories`, { sessionId, storyIds: [story!.id] });
    assert.equal(added.statusCode, 200, added.body);
    assert.equal(items.get(102)!.fields['System.IterationPath'], 'Fabrikam\\Sprint 4');
  });

  test('a project with several teams asks which team’s iterations to read', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const team = await teamIn(owner, FABRIKAM, 'Fabrikam');
    const listing = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=azure`)).json() as SprintListing;
    assert.deepEqual(listing, {
      kind: 'choose-board',
      provider: 'azure',
      boards: [
        { id: FABRIKAM_TEAM, name: 'Fabrikam Team' },
        { id: WEB_TEAM, name: 'Web' },
      ],
    });
    const chosen = (await owner('GET', `/api/capacity/sprints?team=${team}&provider=azure&board=${WEB_TEAM}`)).json() as SprintListing;
    assert.equal(chosen.kind === 'sprints' && chosen.boardId, WEB_TEAM);
  });
});

describe('team defaults in every tracker', () => {
  test('a team chooses an Azure DevOps project or team; one that is gone falls back to the organisation’s', async () => {
    pretend();
    const { owner } = await organisationWithMember(selfHosted);
    await connect(owner);
    const team = (await owner('POST', '/api/teams', { name: 'Web' })).json().id as string;
    const save = (azure: object | null) =>
      owner('PUT', `/api/teams/${team}/settings`, { cards: null, retroTemplate: null, retroVotes: null, linear: null, jira: null, github: null, azure });

    const unknown = await save({ projectId: `${FABRIKAM}/${TAILSPIN_TEAM}`, projectName: 'Nowhere' });
    assert.equal(unknown.statusCode, 400);
    assert.match(unknown.json().message, /That project or team does not exist in Azure DevOps/);
    // GitHub is not connected, so a default there is refused.
    const github = await owner('PUT', `/api/teams/${team}/settings`, {
      cards: null,
      retroTemplate: null,
      retroVotes: null,
      linear: null,
      jira: null,
      github: { projectId: 'acme/web', projectName: 'acme/web' },
      azure: null,
    });
    assert.equal(github.statusCode, 400);

    assert.equal((await save({ projectId: `${FABRIKAM}/${WEB_TEAM}`, projectName: 'Fabrikam / Web' })).statusCode, 204);
    const settings = (await owner('GET', `/api/teams/${team}/settings`)).json();
    assert.deepEqual(settings.azure, { projectId: `${FABRIKAM}/${WEB_TEAM}`, projectName: 'Fabrikam / Web' });
    assert.deepEqual(settings.gone, { jira: false, linear: false, github: false, azure: false, gitlab: false });
    // Imports open on it.
    const id = (await owner('POST', '/api/planning/sessions', { name: 'Sprint 12', teamId: team })).json().id as string;
    const chosen = await owner('GET', `/api/trackers/azure/team-default?meeting=${encodeURIComponent(`/api/planning/sessions/${id}/import`)}`);
    assert.deepEqual(chosen.json(), { projectId: `${FABRIKAM}/${WEB_TEAM}`, projectName: 'Fabrikam / Web' });

    // Left out, as a client from before could, the GitHub and Azure DevOps defaults are cleared.
    const older = await owner('PUT', `/api/teams/${team}/settings`, { cards: null, retroTemplate: null, retroVotes: null, linear: null, jira: null });
    assert.equal(older.statusCode, 204);
    assert.equal((await owner('GET', `/api/teams/${team}/settings`)).json().azure, null);
  });
});

describe('Azure DevOps descriptions as HTML', () => {
  test('HTML is read as Markdown, as Azure DevOps writes it', () => {
    assert.equal(htmlToMarkdown(''), null);
    assert.equal(htmlToMarkdown('<div>One<br>two</div><div><br></div><div>Three &amp; <i>four</i></div>'), 'One\\\ntwo\n\nThree & _four_');
    assert.equal(htmlToMarkdown('<h2>Steps</h2><ol start="3"><li>Open</li><li>Save</li></ol>'), '## Steps\n\n3. Open\n4. Save');
    assert.equal(htmlToMarkdown('<p>See <a href="https://example.com/x">the page</a> and <a href="javascript:alert(1)">this</a>.</p>'), 'See [the page](https://example.com/x) and this\\.');
    assert.equal(htmlToMarkdown('<pre><code>a &lt; b\n  c</code></pre>'), '```\na < b\n  c\n```');
    assert.equal(htmlToMarkdown('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'), '| A | B |\n| --- | --- |\n| 1 | 2 |');
    assert.equal(htmlToMarkdown('<ul><li>☑ Done</li><li>☐ Not yet</li></ul>'), '- [x] Done\n- [ ] Not yet');
    assert.equal(htmlToMarkdown('<p>Unclosed <b>bold<p>Next</p><script>alert(1)</script>'), 'Unclosed **bold**\n\nNext');
    assert.equal(htmlToMarkdown('<img src="https://dev.azure.com/contoso/_apis/wit/attachments/1" alt="Screen">'), '[Screen](https://dev.azure.com/contoso/_apis/wit/attachments/1)');
  });

  test('Markdown is written as HTML, escaped; blocks nobody changed keep their HTML', () => {
    assert.equal(markdownToHtml('A <script> & **b**'), '<p>A &lt;script&gt; &amp; <b>b</b></p>');
    assert.equal(markdownToHtml('[x](javascript:alert) [y](https://example.com/?a=1&b="2")'), '<p>x <a href="https://example.com/?a=1&amp;b=&quot;2&quot;">y</a></p>');
    const previous = '<div style="color:red">Kept <span data-vss-mention="1">@Ada</span></div><div>Old</div>';
    assert.equal(htmlDescription('Kept @Ada\n\nNew', previous), '<div style="color:red">Kept <span data-vss-mention="1">@Ada</span></div>\n<p>New</p>');
    assert.equal(htmlDescription(null, previous), '');
  });

  test('inside a wrapper, each block nobody changed keeps its own HTML: mentions, pictures and colours', () => {
    const mention = '<p>Hello <a href="#" data-vss-mention="version:2.0,abc">@Ada</a></p>';
    const picture = '<p><img src="https://dev.azure.com/contoso/_apis/wit/attachments/1" alt="Shot"></p>';
    const wrapped = `<div style="font-family:Segoe UI">${mention}<p>Old</p>${picture}</div>`;
    const markdown = htmlToMarkdown(wrapped)!;
    assert.equal(markdown, 'Hello @Ada\n\nOld\n\n[Shot](https://dev.azure.com/contoso/_apis/wit/attachments/1)');
    assert.equal(htmlDescription(markdown.replace('Old', 'New'), wrapped), `${mention}\n<p>New</p>\n${picture}`);

    // A line beside a block in a wrapper is kept as it was written too.
    const nested = '<div>First <span style="color:red">line</span><div>Second</div></div>';
    assert.equal(htmlDescription(htmlToMarkdown(nested)!.replace('Second', 'Changed'), nested), 'First <span style="color:red">line</span>\n<p>Changed</p>');
  });
});
