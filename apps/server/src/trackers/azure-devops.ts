import {
  cardNumber,
  isoDateOf,
  type AzureEstimateField,
  type ClosedSprint,
  type SprintIssue,
  type SprintListing,
  type TrackerIssue,
  type TrackerProject,
  type TrackerSprint,
} from '@openscrum/shared';
import { getBearerHandler, getPersonalAccessTokenHandler, WebApi } from 'azure-devops-node-api';
import { CoreApi } from 'azure-devops-node-api/CoreApi.js';
import type { IRequestHandler, IRequestOptions } from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces.js';
import { TimeFrame } from 'azure-devops-node-api/interfaces/WorkInterfaces.js';
import {
  FieldType,
  TreeNodeStructureType,
  WorkItemErrorPolicy,
  type WorkItem,
  type WorkItemClassificationNode,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { ProfileApi } from 'azure-devops-node-api/ProfileApi.js';
import { WorkApi } from 'azure-devops-node-api/WorkApi.js';
import { WorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi.js';
import { WorkItemTrackingProcessApi } from 'azure-devops-node-api/WorkItemTrackingProcessApi.js';
import { htmlDescription, htmlToMarkdown, markdownToHtml } from './html.ts';
import { TrackerError, type TrackedIssue, type Tracker } from './tracker.ts';

// Azure DevOps Services, through azure-devops-node-api, the official SDK. A
// "project" here is an Azure DevOps project, by its id, or one of its teams,
// as projectId/teamId: a team narrows what is read to its area paths and
// reads sprints from its own iterations. A work item is known by its number,
// which is unique in the organisation, and shown as #123.

/** Where Azure DevOps Services keeps an organisation's profile and its list of organisations. */
export const AZURE_DEVOPS_PROFILE_URL = 'https://app.vssps.visualstudio.com';

/**
 * How every request is made: it gives up after 15 seconds and never follows a
 * redirect, so a token is never sent to another host. Nothing is retried: the
 * person sees what Azure DevOps said, as with the other trackers. (The SDK's
 * sign-in handlers ask for a 401 for a sign-in Azure DevOps does not accept,
 * rather than its sign-in page.)
 */
const REQUEST_OPTIONS: IRequestOptions = { socketTimeout: 15_000, allowRedirects: false, allowRetries: false };

/** What a request is signed in with: the token, as a personal access token or (from OAuth) a bearer token. */
const handlerFor = (token: string, oauth: boolean): IRequestHandler =>
  oauth ? getBearerHandler(token) : getPersonalAccessTokenHandler(token);

/** The SDK's client for an address, for what it has no typed method for (the connection, permissions, organisations). */
const webApiFor = (url: string, token: string, oauth: boolean) => new WebApi(url, handlerFor(token, oauth), REQUEST_OPTIONS);

/** A change to a work item: a field set to a value. */
type Patch = { op: 'add'; path: string; value: unknown }[];
const setField = (field: string, value: unknown): Patch[number] => ({ op: 'add', path: `/fields/${field}`, value });

const ORGANIZATION_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,49}$/;

/**
 * The address of an Azure DevOps Services organisation, from what someone
 * typed: its name, or an address at dev.azure.com or visualstudio.com.
 * Undefined for anything else, such as an Azure DevOps Server.
 */
export function normaliseAzureOrganization(value: string): { name: string; url: string } | undefined {
  const text = value.trim();
  let name: string | undefined;
  if (ORGANIZATION_NAME.test(text)) name = text;
  else {
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      return undefined;
    }
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return undefined;
    const host = url.hostname.toLowerCase();
    if (host === 'dev.azure.com') name = url.pathname.split('/').filter(Boolean)[0];
    else name = /^([a-z0-9][a-z0-9-]{0,49})\.visualstudio\.com$/.exec(host)?.[1];
  }
  if (!name || !ORGANIZATION_NAME.test(name)) return undefined;
  return { name, url: `https://dev.azure.com/${name}` };
}

/** The organisation's name, from its address. */
export const organizationNameOf = (url: string) => new URL(url).pathname.split('/').filter(Boolean)[0] ?? url;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isGuid = (value: string) => GUID.test(value);

/** A project, or a project's team, as `projectId` or `projectId/teamId`. */
function placeOf(value: string): { project: string; team: string | null } {
  const [project = '', team, ...rest] = value.split('/');
  if (!isGuid(project) || (team !== undefined && !isGuid(team)) || rest.length > 0) {
    throw new TrackerError('invalid', 'Unknown Azure DevOps project.');
  }
  return { project: project.toLowerCase(), team: team?.toLowerCase() ?? null };
}

/** A work item number, as issues are known here. */
function workItemId(value: string): number {
  if (!/^\d{1,10}$/.test(value)) throw new TrackerError('invalid', 'Unknown Azure DevOps work item.');
  return Number(value);
}

const keyOf = (id: number | string) => `#${id}`;

/**
 * A sprint is a team's iteration, and is known by the project, the team and
 * the iteration together, as their ids without dashes: what capacity
 * planning keeps has room for that, and needs nothing else to find it again.
 */
const sprintIdOf = (project: string, team: string, iteration: string) =>
  [project, team, iteration].map((id) => id.replace(/-/g, '').toLowerCase()).join('.');

function sprintOf(sprintId: string) {
  const parts = sprintId.split('.');
  const guids = parts.map((part) =>
    /^[0-9a-f]{32}$/i.test(part)
      ? `${part.slice(0, 8)}-${part.slice(8, 12)}-${part.slice(12, 16)}-${part.slice(16, 20)}-${part.slice(20)}`.toLowerCase()
      : '',
  );
  if (guids.length !== 3 || guids.some((guid) => !guid)) throw new TrackerError('invalid', 'Unknown Azure DevOps iteration.');
  return { project: guids[0]!, team: guids[1]!, iteration: guids[2]! };
}

/** A WIQL string, quoted. */
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * The conditions of a WIQL query someone typed in: the whole query's WHERE
 * part when they pasted a whole query, otherwise what they typed.
 */
function conditionsOf(wiql: string) {
  const whole = /^\s*select\b[\s\S]*?\bfrom\s+workitems\s+where\b([\s\S]*?)(?:\border\s+by\b[\s\S]*)?$/i.exec(wiql);
  const conditions = (whole ? whole[1]! : wiql).trim();
  if (!conditions || /^\s*select\b/i.test(conditions)) {
    throw new TrackerError('invalid', 'Write the WIQL conditions, such as [System.Tags] CONTAINS \'mobile\'.');
  }
  return conditions;
}

/** An area or iteration path as WIQL writes it, from a classification node's path (\Project\Area\Web). */
const nodePath = (path: string) => {
  const parts = path.split('\\').filter(Boolean);
  return [parts[0], ...parts.slice(2)].join('\\');
};

/** The process templates Azure DevOps comes with, by id, and where each keeps a backlog item's estimate. */
const PROCESS_FIELDS: Record<string, AzureEstimateField> = {
  // Agile
  'adcc42ab-9882-485e-a3ed-7678f01f66bc': { referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints', name: 'Story Points' },
  // Scrum
  '6b724908-ef14-45cf-84f8-768b5384da45': { referenceName: 'Microsoft.VSTS.Scheduling.Effort', name: 'Effort' },
  // CMMI
  '27450541-8e31-4150-9947-dc59f998fc01': { referenceName: 'Microsoft.VSTS.Scheduling.Size', name: 'Size' },
  // Basic
  'b8a3a935-7e91-48b8-a94c-606d37c3e9f2': { referenceName: 'Microsoft.VSTS.Scheduling.Effort', name: 'Effort' },
};

/** The most projects and teams read for one question, and the most projects asked about for a stand-up across all of them. */
const MAX_PROJECTS = 1000;
const MAX_TEAMS = 1000;
const MAX_STANDUP_PROJECTS = 20;

/** The organisation's projects that the token's owner can see, by name, up to a thousand. */
async function allProjects(core: CoreApi): Promise<TrackerProject[]> {
  const found: TrackerProject[] = [];
  for (let skip = 0; skip < MAX_PROJECTS; skip += 100) {
    const page = await core.getProjects('wellFormed', 100, skip);
    for (const each of page ?? []) if (each.id && each.name) found.push({ id: each.id.toLowerCase(), name: each.name });
    if ((page ?? []).length < 100) break;
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** Where a bug keeps what would be its description (in the Agile, Scrum and CMMI processes): its Repro Steps. */
const REPRO_STEPS = 'Microsoft.VSTS.TCM.ReproSteps';

/** The fields read for a work item that is shown or imported. */
const DETAIL_FIELDS = [
  'System.Id',
  'System.Title',
  'System.Description',
  REPRO_STEPS,
  'System.WorkItemType',
  'System.State',
  'System.Tags',
  'System.AssignedTo',
  'System.TeamProject',
  'System.ChangedDate',
];

/** A failure the SDK reports for an HTTP status. */
type HttpFailure = Error & { statusCode: number; result?: { message?: string; typeKey?: string } };
const isHttpFailure = (error: unknown): error is HttpFailure =>
  error instanceof Error && typeof (error as HttpFailure).statusCode === 'number';

/** What Azure DevOps said, without its error number (TF401232: …). */
const saidBy = (error: HttpFailure) => {
  const message = error.result?.message ?? error.message;
  return message.replace(/^(?:TF|VS)\d+:\s*/, '');
};

/** How to describe a failure that depends on what was being done. */
type Wording = {
  /** For a 404. */
  notFound?: string;
  /** For a 403. */
  forbidden?: string;
  /** The start of what is said for a request Azure DevOps would not take as it was. */
  refused?: string;
};

/** Turns what the SDK threw into a TrackerError that says what happened, in words the person can act on. */
export function azureErrorOf(error: unknown, credential: string, wording: Wording = {}): unknown {
  if (error instanceof TrackerError) return error;
  if (isHttpFailure(error)) {
    const { statusCode } = error;
    if (statusCode === 401 || statusCode === 203) {
      return new TrackerError('rejected', `Azure DevOps did not accept the ${credential}.`);
    }
    if (statusCode === 429) {
      return new TrackerError('unavailable', 'Azure DevOps is limiting how often OpenSCRUM can ask it. Try again in a few minutes.');
    }
    if (statusCode === 403) {
      return new TrackerError('invalid', wording.forbidden ?? `Azure DevOps does not let this connection do that: ${saidBy(error)}`);
    }
    if (statusCode === 404) {
      return new TrackerError('invalid', wording.notFound ?? 'Azure DevOps could not find that, or this connection cannot see it.');
    }
    if (statusCode === 400 || statusCode === 409 || statusCode === 412) {
      return new TrackerError('invalid', `${wording.refused ?? 'Azure DevOps would not do that'}: ${saidBy(error)}`);
    }
    return new TrackerError('unavailable', `Azure DevOps returned an error (${statusCode}).`);
  }
  // An answer that is not JSON is the sign-in page of a sign-in it does not accept.
  if (error instanceof SyntaxError) return new TrackerError('rejected', `Azure DevOps did not accept the ${credential}.`);
  if (error instanceof Error) return new TrackerError('unavailable', 'Could not reach Azure DevOps.');
  return error;
}

/** A promise kept for each key, so that one tracker asks once; one that fails is asked again next time. */
function remembered<Value>(load: (key: string) => Promise<Value>) {
  const found = new Map<string, Promise<Value>>();
  return (key: string) => {
    let promise = found.get(key);
    if (!promise) {
      promise = load(key);
      found.set(key, promise);
      promise.catch(() => found.delete(key));
    }
    return promise;
  };
}

/** What Azure DevOps says a state of a work item type is: not started, being worked on, done, or removed. */
type StateCategory = 'Proposed' | 'InProgress' | 'Resolved' | 'Completed' | 'Removed';

/**
 * An Azure DevOps connection has what only Azure DevOps has: a project's area
 * paths to import from, and the organisation's number fields estimates can go to.
 */
export type AzureDevOpsTracker = Tracker & Required<Pick<Tracker, 'listAreas' | 'listNumberFields'>>;

/**
 * Azure DevOps Services. `token` is a personal access token, or (with
 * `oauth`) a Microsoft Entra access token for Azure DevOps. `project`, when
 * set, is the one project the connection may use; everything else is
 * treated as not there. Estimates go to `estimateField` when one was
 * chosen, otherwise to the field each project's process keeps them in.
 */
export function azureDevOpsTracker({
  organizationUrl,
  token,
  oauth = false,
  project: scope = null,
  estimateField = null,
}: {
  organizationUrl: string;
  token: string;
  oauth?: boolean;
  project?: TrackerProject | null;
  estimateField?: AzureEstimateField | null;
}): AzureDevOpsTracker {
  const handlers = [handlerFor(token, oauth)];
  const wit = new WorkItemTrackingApi(organizationUrl, handlers, REQUEST_OPTIONS);
  const core = new CoreApi(organizationUrl, handlers, REQUEST_OPTIONS);
  const work = new WorkApi(organizationUrl, handlers, REQUEST_OPTIONS);
  const processes = new WorkItemTrackingProcessApi(organizationUrl, handlers, REQUEST_OPTIONS);
  const organization = organizationNameOf(organizationUrl);
  const credential = oauth ? 'Microsoft sign-in' : 'personal access token';
  /** Set once Azure DevOps has said the organisation has no Repro Steps field, so it is not asked for again. */
  let reproStepsUnknown = false;

  /** Runs requests to Azure DevOps, turning what goes wrong into TrackerErrors. */
  async function run<Result>(request: () => Promise<Result>, wording?: Wording): Promise<Result> {
    try {
      return await request();
    } catch (error) {
      throw azureErrorOf(error, credential, wording);
    }
  }

  const editWording = (key: string, doing = 'change work items'): Wording => ({
    notFound: `${key} no longer exists in Azure DevOps, or this connection cannot see it.`,
    forbidden: `Azure DevOps does not let this connection ${doing}. The account it was connected with needs to be able to edit work items there.`,
    refused: `Azure DevOps would not save the changes to ${key}`,
  });

  /** The projects the connection can see (only its own one, if it has one), by name. */
  const projects = remembered(async (): Promise<TrackerProject[]> => {
    if (scope) {
      const found = await core.getProject(scope.id);
      return found?.id && found.name ? [{ id: found.id.toLowerCase(), name: found.name }] : [];
    }
    return allProjects(core);
  });

  /** A project the connection can see, by id or name, or an error saying it is not there. */
  async function projectOf(idOrName: string): Promise<TrackerProject> {
    const wanted = idOrName.toLowerCase();
    const found = (await projects('')).find((each) => each.id === wanted || each.name.toLowerCase() === wanted);
    if (!found) throw new TrackerError('invalid', 'Azure DevOps could not find that project, or this connection cannot see it.');
    return found;
  }

  /** Every team the connection can see, by project and then by name, asked for once rather than project by project. */
  const allTeams = remembered(async () => {
    const byProject = new Map<string, TrackerProject[]>();
    for (const team of (await core.getAllTeams(false, MAX_TEAMS)) ?? []) {
      if (!team.id || !team.name || !team.projectId) continue;
      const projectId = team.projectId.toLowerCase();
      byProject.set(projectId, [...(byProject.get(projectId) ?? []), { id: team.id.toLowerCase(), name: team.name }]);
    }
    for (const teams of byProject.values()) teams.sort((a, b) => a.name.localeCompare(b.name));
    return byProject;
  });

  /** A project's teams, by name. */
  const teamsOf = async (projectId: string) => (await allTeams('')).get(projectId) ?? [];

  /** A team of a project, or an error saying it is not there. */
  async function teamOf(projectId: string, teamId: string) {
    const team = (await teamsOf(projectId)).find((each) => each.id === teamId);
    if (!team) throw new TrackerError('invalid', 'Azure DevOps could not find that team, or this connection cannot see it.');
    return team;
  }

  /** A project's work item types, with their states and fields. */
  const typesOf = remembered((projectId: string) => wit.getWorkItemTypes(projectId));

  /** The fields each work item type of a project has, by reference name. */
  const typeFieldsOf = async (projectId: string) =>
    new Map(
      ((await typesOf(projectId)) ?? []).map((type) => [
        type.name ?? '',
        new Set((type.fields ?? []).flatMap((field) => (field.referenceName ? [field.referenceName] : []))),
      ]),
    );

  /** Each work item type of a project, with the category of each of its states. */
  const statesOf = remembered(async (projectId: string) => {
    const types = await typesOf(projectId);
    return new Map(
      (types ?? []).map((type) => [
        type.name ?? '',
        new Map((type.states ?? []).map((state) => [state.name ?? '', (state.category ?? 'Proposed') as StateCategory])),
      ]),
    );
  });

  const categoryOf = async (projectId: string, type: string, state: string) =>
    (await statesOf(projectId)).get(type)?.get(state);

  /** The names of a project's states in these categories, across its work item types. */
  async function statesIn(projectId: string, categories: StateCategory[]) {
    const names = new Set<string>();
    for (const states of (await statesOf(projectId)).values()) {
      for (const [name, category] of states) if (categories.includes(category)) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  /** A project's categories of work item type: which types are backlog items, bugs and tasks, and which is made by default. */
  const categoriesOf = remembered(async (projectId: string) => {
    const found = await wit.getWorkItemTypeCategories(projectId);
    return new Map(
      (found ?? []).map((category) => [
        category.referenceName ?? '',
        {
          default: category.defaultWorkItemType?.name ?? null,
          types: (category.workItemTypes ?? []).flatMap((type) => (type.name ? [type.name] : [])),
        },
      ]),
    );
  });

  /** The work item types that are estimated: backlog items, and bugs. */
  async function backlogTypes(projectId: string) {
    const categories = await categoriesOf(projectId);
    return [
      ...new Set([
        ...(categories.get('Microsoft.RequirementCategory')?.types ?? []),
        ...(categories.get('Microsoft.BugCategory')?.types ?? []),
      ]),
    ];
  }

  /** The work item types of tasks, which are parts of a backlog item and are not counted again. */
  const taskTypes = async (projectId: string) =>
    new Set((await categoriesOf(projectId)).get('Microsoft.TaskCategory')?.types ?? []);

  /**
   * Where a project's process keeps a backlog item's estimate: Story Points
   * (Agile), Effort (Scrum and Basic) or Size (CMMI). A process made from one
   * of those (an inherited process) keeps it where its parent does.
   */
  const processFieldOf = remembered(async (projectId: string): Promise<AzureEstimateField> => {
    const found = await core.getProject(projectId, true);
    const template = found?.capabilities?.processTemplate;
    const typeId = template?.templateTypeId?.toLowerCase() ?? '';
    if (PROCESS_FIELDS[typeId]) return PROCESS_FIELDS[typeId];
    const process = typeId ? await processes.getProcessByItsId(typeId).catch(() => null) : null;
    const parent = process?.parentProcessTypeId?.toLowerCase() ?? '';
    if (PROCESS_FIELDS[parent]) return PROCESS_FIELDS[parent];
    throw new TrackerError(
      'invalid',
      `OpenSCRUM cannot tell which field holds estimates in the process of ${found?.name ?? 'the project'}${template?.templateName ? ` (${template.templateName})` : ''}. Choose the field in Settings, under Issue trackers.`,
    );
  });

  const estimateFieldOf = async (projectId: string) => estimateField ?? (await processFieldOf(projectId));

  /** The area paths a team works in, as a WIQL condition. */
  const teamAreas = remembered(async (key: string) => {
    const [projectId, teamId] = key.split('/') as [string, string];
    const values = await work.getTeamFieldValues({ projectId, teamId });
    // A team can work by another field than its area path; then the project is not narrowed.
    if (values?.field?.referenceName && values.field.referenceName !== 'System.AreaPath') return { condition: null, default: null };
    const paths = (values?.values ?? []).flatMap((value) =>
      value.value ? [`[System.AreaPath] ${value.includeChildren ? 'UNDER' : '='} ${quote(value.value)}`] : [],
    );
    return {
      condition: paths.length > 0 ? `(${paths.join(' OR ')})` : null,
      default: values?.defaultValue ?? null,
    };
  });

  /**
   * Work items by number, with these fields, leaving out any that are gone or
   * cannot be seen, and any outside the connection's own project.
   */
  async function workItems(ids: number[], fields: string[]): Promise<WorkItem[]> {
    const found: WorkItem[] = [];
    const read = (page: number[]) =>
      wit.getWorkItems(
        page,
        [...new Set(['System.Id', 'System.TeamProject', ...fields])].filter(
          (field) => !(field === REPRO_STEPS && reproStepsUnknown),
        ),
        undefined,
        undefined,
        WorkItemErrorPolicy.Omit,
      );
    for (let start = 0; start < ids.length; start += 200) {
      const page = ids.slice(start, start + 200);
      let items: WorkItem[];
      try {
        items = await read(page);
      } catch (error) {
        // An organisation without the field at all (one that only uses the
        // Basic process, which has no bugs): asked again without it.
        if (reproStepsUnknown || !fields.includes(REPRO_STEPS) || !isHttpFailure(error) || error.statusCode !== 400 || !saidBy(error).includes(REPRO_STEPS)) {
          throw error;
        }
        reproStepsUnknown = true;
        items = await read(page);
      }
      found.push(...(items ?? []).filter((item): item is WorkItem => Boolean(item?.id)));
    }
    if (!scope) return found;
    const own = (await projects(''))[0]?.name.toLowerCase();
    return found.filter((item) => String(item.fields?.['System.TeamProject'] ?? '').toLowerCase() === own);
  }

  /** One work item with these fields, or an error saying it is not there. */
  async function workItem(id: number, key: string, fields: string[]) {
    const [found] = await workItems([id], fields);
    if (!found) throw new TrackerError('invalid', `${key} no longer exists in Azure DevOps, or this connection cannot see it.`);
    return found;
  }

  /**
   * Changes a work item. Azure DevOps answers a work item that has gone since
   * it was read with a 404, which the SDK gives back as nothing rather than
   * an error, so that is said here.
   */
  async function change(id: number, key: string, patch: Patch) {
    const changed = await wit.updateWorkItem(null, patch, id);
    if (!changed?.id) throw new TrackerError('invalid', `${key} no longer exists in Azure DevOps, or this connection cannot see it.`);
  }

  /**
   * The field a work item's description is in: a bug's Repro Steps, where
   * its type has them (Agile, Scrum and CMMI bugs show no Description), and
   * otherwise its Description. A bug whose Repro Steps are empty while its
   * Description is not, as one moved from another type can be, keeps that.
   */
  async function descriptionFieldOf(item: WorkItem): Promise<string> {
    const fields = item.fields ?? {};
    const type = String(fields['System.WorkItemType'] ?? '');
    const project = (await projects('')).find((each) => each.name.toLowerCase() === projectNameOf(item).toLowerCase());
    if (!project || !(await categoriesOf(project.id)).get('Microsoft.BugCategory')?.types.includes(type)) {
      return 'System.Description';
    }
    const has = fields[REPRO_STEPS] !== undefined || Boolean((await typeFieldsOf(project.id)).get(type)?.has(REPRO_STEPS));
    if (!has) return 'System.Description';
    const blank = (value: unknown) => htmlToMarkdown(value) === null;
    return blank(fields[REPRO_STEPS]) && !blank(fields['System.Description']) ? 'System.Description' : REPRO_STEPS;
  }

  const projectNameOf = (item: WorkItem) => String(item.fields?.['System.TeamProject'] ?? '');

  const urlOf = (item: WorkItem) =>
    `${organizationUrl}/${encodeURIComponent(projectNameOf(item))}/_workitems/edit/${item.id}`;

  const asIssue = (item: WorkItem): TrackerIssue => ({
    id: String(item.id),
    key: keyOf(item.id!),
    title: String(item.fields?.['System.Title'] ?? ''),
    url: urlOf(item),
  });

  const tagsOf = (item: WorkItem) =>
    String(item.fields?.['System.Tags'] ?? '')
      .split(';')
      .map((tag) => tag.trim())
      .filter(Boolean);

  /** Runs WIQL, and gives the numbers of up to `top` work items it found. */
  async function query(conditions: string[], top = 50) {
    const result = await wit.queryByWiql(
      { query: `SELECT [System.Id] FROM WorkItems WHERE ${conditions.join(' AND ')} ORDER BY [System.ChangedDate] DESC` },
      undefined,
      false,
      top,
    );
    return (result?.workItems ?? []).flatMap((ref) => (ref.id ? [ref.id] : [])).slice(0, top);
  }

  /** A team of a project to read iterations from: the one in `place`, the one chosen, or the project's only one. */
  async function sprintTeam(
    projectId: string,
    boardId?: string | null,
  ): Promise<
    | { project: TrackerProject; team: TrackerProject; fromBoard: boolean }
    | { project: TrackerProject; teams: TrackerProject[] }
  > {
    const place = placeOf(projectId);
    const project = await projectOf(place.project);
    const chosen = place.team ?? (boardId && isGuid(boardId) ? boardId.toLowerCase() : null);
    if (chosen) return { project, team: await teamOf(project.id, chosen), fromBoard: !place.team };
    const teams = await teamsOf(project.id);
    if (teams.length === 1) return { project, team: teams[0]!, fromBoard: true };
    return { project, teams };
  }

  /** A team's iterations, with when each runs and whether it is past, current or to come. */
  async function iterationsOf(projectId: string, teamId: string) {
    const found = await work.getTeamIterations({ projectId, teamId });
    return (found ?? []).flatMap((iteration) => {
      if (!iteration.id || !iteration.name) return [];
      const frame = iteration.attributes?.timeFrame as TimeFrame | string | undefined;
      const timeFrame =
        frame === TimeFrame.Past || frame === 'past'
          ? 'past'
          : frame === TimeFrame.Current || frame === 'current'
            ? 'current'
            : 'future';
      const date = (value: Date | string | undefined) => (value ? isoDateOf(new Date(value)) : null);
      return [
        {
          id: iteration.id.toLowerCase(),
          name: iteration.name,
          path: iteration.path ?? iteration.name,
          timeFrame,
          startDate: date(iteration.attributes?.startDate),
          endDate: date(iteration.attributes?.finishDate),
        },
      ];
    });
  }

  /** The iteration of a sprint, with its path, or an error saying it is gone. */
  async function iterationOf(sprintId: string) {
    const sprint = sprintOf(sprintId);
    await teamOf((await projectOf(sprint.project)).id, sprint.team);
    const iteration = await work.getTeamIteration({ projectId: sprint.project, teamId: sprint.team }, sprint.iteration);
    if (!iteration?.path) throw new TrackerError('invalid', 'That iteration no longer exists in Azure DevOps, or the team no longer has it.');
    return { ...sprint, path: iteration.path };
  }

  /** The backlog items of a team's iteration (its tasks left out), with their states and estimates. */
  async function iterationItems(projectId: string, teamId: string, iterationId: string) {
    const project = await projectOf(projectId);
    const listed = await work.getIterationWorkItems({ projectId, teamId }, iterationId);
    const ids = [
      ...new Set((listed?.workItemRelations ?? []).flatMap((relation) => (relation.target?.id ? [relation.target.id] : []))),
    ];
    const field = await estimateFieldOf(project.id);
    const tasks = await taskTypes(project.id);
    const items = await workItems(ids, ['System.WorkItemType', 'System.State', field.referenceName]);
    return Promise.all(
      items
        .filter((item) => !tasks.has(String(item.fields?.['System.WorkItemType'] ?? '')))
        .map(async (item) => {
          const value = item.fields?.[field.referenceName];
          const type = String(item.fields?.['System.WorkItemType'] ?? '');
          const state = String(item.fields?.['System.State'] ?? '');
          return {
            id: item.id!,
            points: typeof value === 'number' && Number.isFinite(value) ? value : null,
            category: await categoryOf(project.id, type, state),
          };
        }),
    );
  }

  return {
    verify: () =>
      run(async () => {
        const connection = await webApiFor(organizationUrl, token, oauth).connect();
        if (!connection?.authenticatedUser?.id) throw new TrackerError('rejected', `Azure DevOps did not accept the ${credential}.`);
        if (!scope) return organization;
        const [own] = await projects('');
        if (!own) throw new TrackerError('invalid', 'Azure DevOps could not find that project, or this connection cannot see it.');
        return `${organization} / ${own.name}`;
      }),

    // Each project, and each of its teams after it.
    listProjects: () =>
      run(async () => {
        const places: TrackerProject[] = [];
        for (const project of await projects('')) {
          places.push(project);
          for (const team of await teamsOf(project.id)) {
            places.push({ id: `${project.id}/${team.id}`, name: `${project.name} / ${team.name}` });
          }
        }
        return places;
      }),

    async listIssues(projectId, { search: text, sprint, status, area, wiql } = {}) {
      const place = placeOf(projectId);
      const conditions = wiql ? conditionsOf(wiql) : null;
      return run(async () => {
        const project = await projectOf(place.project);
        const clauses = [`[System.TeamProject] = ${quote(project.name)}`];
        const done = await statesIn(project.id, ['Completed', 'Removed']);
        if (done.length > 0) clauses.push(`[System.State] NOT IN (${done.map(quote).join(', ')})`);
        // Backlog items and bugs, unless the WIQL says what to look for.
        const types = await backlogTypes(project.id);
        if (!conditions && types.length > 0) clauses.push(`[System.WorkItemType] IN (${types.map(quote).join(', ')})`);
        if (place.team) {
          await teamOf(project.id, place.team);
          const areas = (await teamAreas(`${project.id}/${place.team}`)).condition;
          if (areas) clauses.push(areas);
        }
        if (area) clauses.push(`[System.AreaPath] UNDER ${quote(area)}`);
        if (status) clauses.push(`[System.State] = ${quote(status)}`);
        if (sprint === 'backlog') {
          // Not in any of the team's sprints: on its backlog iteration itself.
          const found = await sprintTeam(projectId);
          const settings =
            'team' in found ? await work.getTeamSettings({ projectId: project.id, teamId: found.team.id }) : null;
          clauses.push(`[System.IterationPath] = ${quote(settings?.backlogIteration?.path || project.name)}`);
        } else if (sprint) {
          const iteration = await iterationOf(sprint);
          if (iteration.project !== project.id) throw new TrackerError('invalid', 'That iteration is in another project.');
          clauses.push(`[System.IterationPath] UNDER ${quote(iteration.path)}`);
        }
        if (text) {
          const number = /^#?(\d{1,10})$/.exec(text.trim())?.[1];
          const title = `[System.Title] CONTAINS ${quote(text)}`;
          clauses.push(number ? `(${title} OR [System.Id] = ${number})` : title);
        }
        if (conditions) clauses.push(`(${conditions})`);
        const ids = await query(clauses);
        // WIQL can reach beyond the project, so what came back is checked.
        const items = await workItems(ids, ['System.Title']);
        return items
          .filter((item) => projectNameOf(item).toLowerCase() === project.name.toLowerCase())
          .sort((a, b) => ids.indexOf(a.id!) - ids.indexOf(b.id!))
          .map(asIssue);
      }, {
        notFound: 'Azure DevOps could not find that project, or this connection cannot see it.',
        refused: 'Azure DevOps would not run that WIQL',
      });
    },

    async listStatuses(projectId) {
      const place = placeOf(projectId);
      return run(async () => {
        const project = await projectOf(place.project);
        const types = new Set(await backlogTypes(project.id));
        const names = new Set<string>();
        for (const [type, states] of await statesOf(project.id)) {
          if (types.size > 0 && !types.has(type)) continue;
          for (const [name, category] of states) if (category !== 'Completed' && category !== 'Removed') names.add(name);
        }
        return [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ id: name, name }));
      });
    },

    async listAreas(projectId) {
      const place = placeOf(projectId);
      return run(async () => {
        const project = await projectOf(place.project);
        // The root nodes, rather than the areas' own: the SDK leaves out a
        // route value of 0, which TreeStructureGroup.Areas is.
        const roots = await wit.getRootNodes(project.id, 10);
        const root = (roots ?? []).find(
          (node) => node.structureType === TreeNodeStructureType.Area || String(node.structureType) === 'area',
        );
        const paths: string[] = [];
        const walk = (node: WorkItemClassificationNode | null | undefined) => {
          if (!node) return;
          if (node.path) paths.push(nodePath(node.path));
          for (const child of node.children ?? []) walk(child);
        };
        walk(root);
        return paths;
      });
    },

    async getIssues(ids) {
      const numbers = ids.map(workItemId);
      if (numbers.length === 0) return [];
      return run(async () => {
        const known = await projects('');
        const items = await workItems(numbers, DETAIL_FIELDS);
        const descriptionFields = await Promise.all(items.map(descriptionFieldOf));
        return items.map((item, index): TrackedIssue => {
          const fields = item.fields ?? {};
          const assignee = fields['System.AssignedTo'] as { displayName?: string; uniqueName?: string } | undefined;
          const projectName = projectNameOf(item);
          return {
            ...asIssue(item),
            description: htmlToMarkdown(fields[descriptionFields[index]!]),
            issueType: fields['System.WorkItemType'] ? String(fields['System.WorkItemType']) : null,
            status: fields['System.State'] ? String(fields['System.State']) : null,
            labels: tagsOf(item),
            assignee: assignee?.displayName ?? assignee?.uniqueName ?? null,
            projectId: known.find((each) => each.name.toLowerCase() === projectName.toLowerCase())?.id ?? projectName,
            updatedAt: fields['System.ChangedDate'] ? new Date(fields['System.ChangedDate'] as string).toISOString() : null,
          };
        });
      });
    },

    async updateIssue(issue, changes) {
      const id = workItemId(issue.id);
      await run(async () => {
        const item = await workItem(id, issue.key, ['System.Tags', 'System.Description', REPRO_STEPS, 'System.WorkItemType']);
        const patch: Patch = [];
        const set = (field: string, value: unknown) => patch.push(setField(field, value));
        if (changes.title !== undefined) set('System.Title', changes.title);
        if (changes.description !== undefined) {
          // Into the field it was read from: a bug's Repro Steps, or the Description.
          const field = await descriptionFieldOf(item);
          set(field, htmlDescription(changes.description ?? null, item.fields?.[field]));
        }
        const { add = [], remove = [] } = changes.labels ?? {};
        if (add.length + remove.length > 0) {
          // Tags are free text in Azure DevOps, and a new one is made when it is first used.
          const removing = new Set(remove.map((tag) => tag.toLowerCase()));
          const tags = tagsOf(item).filter((tag) => !removing.has(tag.toLowerCase()));
          for (const tag of add) {
            if (tag.includes(';')) throw new TrackerError('invalid', `An Azure DevOps tag cannot have a semicolon in it: ${tag}`);
            if (!tags.some((each) => each.toLowerCase() === tag.toLowerCase())) tags.push(tag);
          }
          set('System.Tags', tags.join('; '));
        }
        if (patch.length > 0) await change(id, issue.key, patch);
      }, editWording(issue.key));
    },

    async upsertComment(issue, commentId, markdown) {
      const id = workItemId(issue.id);
      return run(async () => {
        const item = await workItem(id, issue.key, []);
        const project = projectNameOf(item);
        const text = markdownToHtml(markdown);
        if (commentId && /^\d{1,10}$/.test(commentId)) {
          try {
            const updated = await wit.updateComment({ text }, project, id, Number(commentId));
            if (updated?.id) return String(updated.id);
          } catch (error) {
            // Deleted in Azure DevOps since, so a new one is added.
            if (!isHttpFailure(error) || error.statusCode !== 404) throw error;
          }
        }
        const created = await wit.addComment({ text }, project, id);
        if (!created?.id) throw new TrackerError('unavailable', 'Azure DevOps did not say which comment it added.');
        return String(created.id);
      }, editWording(issue.key, 'comment on work items'));
    },

    async listLabels(projectId) {
      const place = placeOf(projectId);
      return run(async () => {
        const project = await projectOf(place.project);
        const tags = await wit.getTags(project.id);
        return {
          labels: (tags ?? []).flatMap((tag) => (tag.name ? [tag.name] : [])).sort((a, b) => a.localeCompare(b)),
          freeText: true,
        };
      });
    },

    async setEstimate(issue, estimate) {
      const id = workItemId(issue.id);
      const value = cardNumber(estimate);
      const wording = editWording(issue.key);
      await run(async () => {
        const item = await workItem(id, issue.key, ['System.WorkItemType']);
        const field = await estimateFieldOf((await projectOf(projectNameOf(item))).id);
        if (value === null) {
          throw new TrackerError('invalid', `${field.name} in Azure DevOps is a number, so ${estimate} cannot be stored on ${issue.key}.`);
        }
        try {
          await change(id, issue.key, [setField(field.referenceName, value)]);
        } catch (error) {
          // The field is not on this kind of work item, such as Story Points on a Task.
          if (isHttpFailure(error) && error.statusCode === 400 && saidBy(error).includes(field.referenceName)) {
            throw new TrackerError(
              'invalid',
              `${issue.key} is a ${String(item.fields?.['System.WorkItemType'] ?? 'work item')}, which has no ${field.name} in Azure DevOps.`,
            );
          }
          throw error;
        }
      }, wording);
    },

    async createIssue({ projectId, title, retrospective, description, labels = [], assigneeEmail, actionItem = false }) {
      const place = placeOf(projectId);
      return run(async () => {
        const project = await projectOf(place.project);
        const categories = await categoriesOf(project.id);
        // An action item, from a retrospective or a health check, is a task; a
        // story is the process's backlog item: a User Story (Agile), Product
        // Backlog Item (Scrum), Requirement (CMMI) or Issue (Basic).
        const type = actionItem || retrospective
          ? (categories.get('Microsoft.TaskCategory')?.default ?? 'Task')
          : (categories.get('Microsoft.RequirementCategory')?.default ?? 'Issue');
        const patch: Patch = [];
        const set = (field: string, value: unknown) => patch.push(setField(field, value));
        set('System.Title', title);
        const html = retrospective
          ? `<p>From the retrospective <a href="${retrospective.url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">${retrospective.name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</a>.</p>`
          : description
            ? markdownToHtml(description)
            : '';
        if (html) set('System.Description', html);
        if (labels.some((label) => label.includes(';'))) throw new TrackerError('invalid', 'An Azure DevOps tag cannot have a semicolon in it.');
        if (labels.length > 0) set('System.Tags', labels.join('; '));
        if (place.team) {
          await teamOf(project.id, place.team);
          const area = (await teamAreas(`${project.id}/${place.team}`)).default;
          if (area) set('System.AreaPath', area);
        }
        const create = (operations: Patch) => wit.createWorkItem(null, operations, project.id, type);
        let created: WorkItem;
        if (assigneeEmail) {
          try {
            created = await create([...patch, setField('System.AssignedTo', assigneeEmail)]);
          } catch (error) {
            // Nobody in Azure DevOps has that address: the work item is made without anyone on it.
            if (!isHttpFailure(error) || error.statusCode !== 400) throw error;
            created = await create(patch);
          }
        } else {
          created = await create(patch);
        }
        if (!created?.id) throw new TrackerError('unavailable', 'Azure DevOps did not say which work item it made.');
        return {
          id: String(created.id),
          key: keyOf(created.id),
          title,
          url: `${organizationUrl}/${encodeURIComponent(project.name)}/_workitems/edit/${created.id}`,
        };
      }, {
        notFound: 'Azure DevOps could not find that project, or this connection cannot see it.',
        forbidden: 'Azure DevOps does not let this connection create work items there. The account it was connected with needs to be able to edit work items in the project.',
        refused: 'Azure DevOps would not create the work item',
      });
    },

    // The kind of work item made depends on the process, so nothing is chosen.
    listIssueTypes: async () => [],

    async listInProgressFor(email, scopeId) {
      const place = scopeId ? placeOf(scopeId) : null;
      return run(async () => {
        const candidates = place ? [await projectOf(place.project)] : (await projects('')).slice(0, MAX_STANDUP_PROJECTS);
        const perProject: string[] = [];
        for (const project of candidates) {
          const states = await statesIn(project.id, ['InProgress']);
          if (states.length === 0) continue;
          const conditions = [`[System.TeamProject] = ${quote(project.name)}`, `[System.State] IN (${states.map(quote).join(', ')})`];
          if (place?.team) {
            await teamOf(project.id, place.team);
            const areas = (await teamAreas(`${project.id}/${place.team}`)).condition;
            if (areas) conditions.push(areas);
          }
          perProject.push(`(${conditions.join(' AND ')})`);
        }
        if (perProject.length === 0) return [];
        let ids: number[];
        try {
          ids = await query([`[System.AssignedTo] = ${quote(email)}`, `(${perProject.join(' OR ')})`]);
        } catch (error) {
          // Nobody in Azure DevOps has that address, which is not an error.
          if (isHttpFailure(error) && error.statusCode === 400 && /identit/i.test(saidBy(error))) return [];
          throw error;
        }
        const items = await workItems(ids, ['System.Title', 'System.WorkItemType', 'System.State']);
        const known = new Map(candidates.map((project) => [project.name.toLowerCase(), project.id]));
        const found: TrackerIssue[] = [];
        for (const item of items.sort((a, b) => ids.indexOf(a.id!) - ids.indexOf(b.id!))) {
          const projectId = known.get(projectNameOf(item).toLowerCase());
          if (!projectId) continue;
          const category = await categoryOf(
            projectId,
            String(item.fields?.['System.WorkItemType'] ?? ''),
            String(item.fields?.['System.State'] ?? ''),
          );
          if (category === 'InProgress') found.push(asIssue(item));
        }
        return found;
      });
    },

    async listSprints({ projectId, boardId, includeClosed }): Promise<SprintListing> {
      return run(async () => {
        const found = await sprintTeam(projectId, boardId);
        if ('teams' in found) return { kind: 'choose-board', provider: 'azure', boards: found.teams };
        const { project, team, fromBoard } = found;
        const all = await iterationsOf(project.id, team.id);
        const toSprint = (iteration: (typeof all)[number]): TrackerSprint => ({
          id: sprintIdOf(project.id, team.id, iteration.id),
          name: iteration.name,
          state:
            iteration.timeFrame === 'current'
              ? 'active'
              : iteration.timeFrame === 'past'
                ? 'closed'
                : 'future',
          startDate: iteration.startDate,
          endDate: iteration.endDate,
        });
        const active = all.filter((iteration) => iteration.timeFrame === 'current').map(toSprint);
        const closed = includeClosed
          ? all
              .filter((iteration) => iteration.timeFrame === 'past')
              .sort((a, b) => (b.endDate ?? '').localeCompare(a.endDate ?? ''))
              .slice(0, 10)
              .map(toSprint)
          : [];
        const future = all
          .filter((iteration) => iteration.timeFrame !== 'current' && iteration.timeFrame !== 'past')
          .map(toSprint);
        return { kind: 'sprints', provider: 'azure', boardId: fromBoard ? team.id : null, sprints: [...active, ...closed, ...future] };
      });
    },

    async listSprintIssues(sprintId): Promise<SprintIssue[]> {
      const sprint = sprintOf(sprintId);
      return run(async () => {
        const project = await projectOf(sprint.project);
        await teamOf(project.id, sprint.team);
        const listed = await work.getIterationWorkItems({ projectId: sprint.project, teamId: sprint.team }, sprint.iteration);
        const ids = [
          ...new Set(
            (listed?.workItemRelations ?? []).flatMap((relation) => (relation.target?.id ? [relation.target.id] : [])),
          ),
        ];
        if (ids.length === 0) return [];
        const tasks = await taskTypes(project.id);
        const items = await workItems(ids, ['System.Title', 'System.WorkItemType', 'System.State']);
        return Promise.all(
          items
            .filter((item) => !tasks.has(String(item.fields?.['System.WorkItemType'] ?? '')))
            .map(async (item): Promise<SprintIssue> => {
              const type = String(item.fields?.['System.WorkItemType'] ?? '');
              const state = String(item.fields?.['System.State'] ?? '');
              const category = await categoryOf(project.id, type, state);
              return {
                ...asIssue(item),
                status: state || null,
                completed: category === 'Completed',
              };
            }),
        );
      }, { notFound: 'That iteration no longer exists in Azure DevOps, or the team no longer has it.' });
    },

    async sprintPoints(sprintId) {
      const sprint = sprintOf(sprintId);
      return run(async () => {
        await teamOf((await projectOf(sprint.project)).id, sprint.team);
        const items = await iterationItems(sprint.project, sprint.team, sprint.iteration);
        return {
          points: items.reduce((sum, item) => sum + (item.points ?? 0), 0),
          issues: items.length,
          unestimated: items.filter((item) => item.points === null).length,
        };
      }, { notFound: 'That iteration no longer exists in Azure DevOps, or the team no longer has it.' });
    },

    async closedSprintVelocity({ projectId, boardId }, count): Promise<ClosedSprint[]> {
      return run(async () => {
        const found = await sprintTeam(projectId, boardId);
        if ('teams' in found) {
          throw new TrackerError('invalid', 'Choose which of the project’s teams to read iterations from.');
        }
        const { project, team } = found;
        const past = (await iterationsOf(project.id, team.id))
          .filter((iteration) => iteration.timeFrame === 'past')
          .sort((a, b) => (b.endDate ?? '').localeCompare(a.endDate ?? ''))
          .slice(0, count);
        const closed: ClosedSprint[] = [];
        for (const iteration of past) {
          const items = await iterationItems(project.id, team.id, iteration.id);
          closed.push({
            id: sprintIdOf(project.id, team.id, iteration.id),
            name: iteration.name,
            points: items.filter((item) => item.category === 'Completed').reduce((sum, item) => sum + (item.points ?? 0), 0),
          });
        }
        return closed;
      });
    },

    async addToSprint(sprintId, issueIds) {
      const numbers = issueIds.map(workItemId);
      await run(async () => {
        const iteration = await iterationOf(sprintId);
        const project = await projectOf(iteration.project);
        const items = await workItems(numbers, ['System.IterationPath']);
        for (const id of numbers) {
          const item = items.find((each) => each.id === id);
          if (!item || projectNameOf(item).toLowerCase() !== project.name.toLowerCase()) {
            throw new TrackerError('invalid', `${keyOf(id)} is not in ${project.name} in Azure DevOps, so it cannot go in its iteration.`);
          }
          // Already there: nothing to do.
          if (item.fields?.['System.IterationPath'] === iteration.path) continue;
          await change(id, keyOf(id), [setField('System.IterationPath', iteration.path)]);
        }
      }, {
        forbidden: 'Azure DevOps does not let this connection change work items there. The account it was connected with needs to be able to edit work items in the project.',
        refused: 'Azure DevOps would not put the work items in the iteration',
      });
    },

    listNumberFields: () =>
      run(async () => {
        const fields = await wit.getFields();
        return (fields ?? [])
          .filter(
            (field) =>
              field.referenceName &&
              field.name &&
              !field.readOnly &&
              !field.isDeleted &&
              (field.type === FieldType.Double || field.type === FieldType.Integer) &&
              !field.referenceName.startsWith('System.'),
          )
          .map((field) => ({ referenceName: field.referenceName!, name: field.name! }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }),
  };
}

// ── Connecting ──────────────────────────────────────────────────────────────

/** The security namespaces that say who administers an organisation (Collection) and a project (Project). */
const COLLECTION_NAMESPACE = '3e65f728-f8bc-4ecd-8764-7e378b19bfa7';
const PROJECT_NAMESPACE = '52d39943-cb85-4d7f-8fa8-c6baac873819';
/** GENERIC_WRITE: "Edit instance-level information" in an organisation, "Edit project-level information" in a project. */
const GENERIC_WRITE = 2;

/**
 * What the person whose token this is administers in an organisation: the
 * whole of it (a Project Collection Administrator), or which of its projects
 * (a Project Administrator of each). Asked with their own token, so it is
 * what Azure DevOps says about them.
 */
export async function azureAdministered(details: {
  organizationUrl: string;
  token: string;
  oauth: boolean;
}): Promise<{ all: boolean; projects: TrackerProject[] }> {
  const { organizationUrl, token, oauth } = details;
  const credential = oauth ? 'Microsoft sign-in' : 'personal access token';
  try {
    const { rest } = webApiFor(organizationUrl, token, oauth);
    const allowed = async (namespace: string, tokens: string[]) => {
      if (tokens.length === 0) return [];
      const params = new URLSearchParams({
        tokens: tokens.join(','),
        alwaysAllowAdministrators: 'true',
        delimiter: ',',
        'api-version': '7.1',
      });
      const response = await rest.get<{ value?: boolean[] }>(
        `${organizationUrl}/_apis/permissions/${namespace}/${GENERIC_WRITE}?${params}`,
      );
      return response.result?.value ?? [];
    };
    const [all] = await allowed(COLLECTION_NAMESPACE, ['NAMESPACE']);
    const projects = await allProjects(new CoreApi(organizationUrl, [handlerFor(token, oauth)], REQUEST_OPTIONS));
    const administered: TrackerProject[] = [];
    for (let start = 0; start < projects.length; start += 50) {
      const page = projects.slice(start, start + 50);
      const answers = await allowed(
        PROJECT_NAMESPACE,
        page.map((project) => `$PROJECT:vstfs:///Classification/TeamProject/${project.id}`),
      );
      page.forEach((project, index) => answers[index] && administered.push(project));
    }
    return { all: all === true, projects: administered };
  } catch (error) {
    throw azureErrorOf(error, credential, {
      forbidden: `Azure DevOps would not say what you administer. ${oauth ? '' : 'Give the personal access token the Security (Manage) scope as well. '}`.trim(),
    });
  }
}

/** The Azure DevOps Services organisations a Microsoft sign-in is a member of. */
export async function azureOrganizations(accessToken: string): Promise<{ id: string; name: string; url: string }[]> {
  try {
    const profiles = new ProfileApi(AZURE_DEVOPS_PROFILE_URL, [handlerFor(accessToken, true)], REQUEST_OPTIONS);
    const me = await profiles.getProfile('me');
    if (!me?.id) throw new TrackerError('rejected', 'Azure DevOps did not accept the Microsoft sign-in.');
    const params = new URLSearchParams({ memberId: me.id, 'api-version': '7.1' });
    const response = await webApiFor(AZURE_DEVOPS_PROFILE_URL, accessToken, true).rest.get<{
      value?: { accountName?: string }[];
    }>(`${AZURE_DEVOPS_PROFILE_URL}/_apis/accounts?${params}`);
    return (response.result?.value ?? [])
      .flatMap((account) => {
        const found = account.accountName ? normaliseAzureOrganization(account.accountName) : undefined;
        return found ? [{ id: found.name, name: found.name, url: found.url }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    throw azureErrorOf(error, 'Microsoft sign-in');
  }
}
