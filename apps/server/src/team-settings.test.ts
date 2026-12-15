import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";
import type {
  PlanningState,
  RetrospectiveState,
  TeamSettings,
  TeamSettingsInput,
} from "@openscrum/shared";
import {
  createOrganisation,
  hosted,
  organisationWithMember,
  selfHosted,
  signUp,
  visitor,
  type Visitor,
} from "./testing.ts";

const LINEAR_KEY = "good-linear-key";
const ENGINEERING = "00000000-0000-4000-8000-000000000001";
const DESIGN = "00000000-0000-4000-8000-000000000002";

/**
 * Replaces `fetch` with a pretend Linear that lists `teams` and creates
 * issues, and returns the teams (remove one to make it disappear from Linear)
 * and the issues created.
 */
function pretendLinear() {
  const teams = [
    { id: ENGINEERING, name: "Engineering", key: "ENG" },
    { id: DESIGN, name: "Design", key: "DES" },
  ];
  const created: { teamId: string; title: string }[] = [];
  mock.method(globalThis, "fetch", (async (
    input: URL | string,
    init: RequestInit = {},
  ) => {
    const url = new URL(input);
    if (url.hostname !== "api.linear.app") {
      return new Response("", { status: 404 });
    }
    const body = JSON.parse(String(init.body));
    const operation = /(?:query|mutation) (\w+)/.exec(body.query)?.[1];
    if (operation === "organization") {
      return Response.json({
        data: { organization: { id: "org", name: "Acme", projectStatuses: [] } },
      });
    }
    if (operation === "teams") {
      return Response.json({
        data: { teams: { nodes: teams, pageInfo: { hasNextPage: false } } },
      });
    }
    if (operation === "users") {
      return Response.json({
        data: { users: { nodes: [], pageInfo: { hasNextPage: false } } },
      });
    }
    if (operation === "createIssue") {
      created.push({
        teamId: body.variables.input.teamId,
        title: body.variables.input.title,
      });
      return Response.json({
        data: {
          issueCreate: {
            success: true,
            lastSyncId: 1,
            issue: { id: `issue-${created.length}` },
          },
        },
      });
    }
    if (operation === "createdIssue") {
      return Response.json({
        data: {
          issue: {
            id: body.variables.id,
            identifier: `ENG-${created.length}`,
            title: "",
            url: `https://linear.app/acme/issue/ENG-${created.length}`,
          },
        },
      });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch);
  return { teams, created };
}

afterEach(() => mock.restoreAll());

const userIdOf = async (call: Visitor) =>
  (await call("GET", "/api/auth/get-session")).json().user.id as string;

/** Someone who joins the organisation of `owner` by invitation. */
async function join(
  owner: Visitor,
  email: string,
  role: "member" | "admin" = "member",
) {
  const invitation = (
    await owner("POST", "/api/auth/organization/invite-member", { email, role })
  ).json();
  const person = visitor(selfHosted);
  await signUp(person, email, { invitationId: invitation.id });
  await person("POST", "/api/auth/organization/accept-invitation", {
    invitationId: invitation.id,
  });
  return person;
}

async function createTeam(call: Visitor, name: string) {
  const response = await call("POST", "/api/teams", { name });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

/** Someone in an organisation of their own, on a hosted server. */
async function outsider() {
  const person = visitor(hosted);
  await signUp(person, "outsider@example.com");
  await createOrganisation(person, "Elsewhere");
  return person;
}

/** Every setting on the organisation's default, except those given. */
const settings = (own: Partial<TeamSettingsInput> = {}): TeamSettingsInput => ({
  cards: null,
  retroTemplate: null,
  retroVotes: null,
  privateRetrospectives: false,
  privateHealthChecks: false,
  linear: null,
  jira: null,
  github: null,
  azure: null,
  gitlab: null,
  ...own,
});

const saveSettings = (
  call: Visitor,
  teamId: string,
  own?: Partial<TeamSettingsInput>,
) => call("PUT", `/api/teams/${teamId}/settings`, settings(own));

const settingsOf = async (call: Visitor, teamId: string) =>
  (await call("GET", `/api/teams/${teamId}/settings`)).json() as TeamSettings;

const startSession = async (call: Visitor, body: object = {}) =>
  (
    await call("POST", "/api/planning/sessions", { name: "Planning", ...body })
  ).json().id as string;
const cardsOf = async (call: Visitor, id: string) =>
  ((await call("GET", `/api/planning/sessions/${id}`)).json() as PlanningState)
    .cards;

const startRetro = async (call: Visitor, body: object = {}) =>
  (await call("POST", "/api/retrospectives", { name: "Retro", ...body })).json()
    .id as string;
const retroOf = async (call: Visitor, id: string) =>
  (await call("GET", `/api/retrospectives/${id}`)).json() as RetrospectiveState;
const columnKeys = (retro: RetrospectiveState) =>
  retro.columns.map((column) => column.key);

const destination = (id: string, name: string) => ({
  projectId: id,
  projectName: name,
});
const engineering = destination(ENGINEERING, "Engineering (ENG)");
const design = destination(DESIGN, "Design (DES)");

/** Moves a retrospective to the step where action items are written. */
async function toDiscussion(call: Visitor, id: string) {
  for (const from of ["write", "group", "vote"]) {
    await call("POST", `/api/retrospectives/${id}/next`, { from });
  }
}

describe("team settings", () => {
  test("a team falls back to the organisation's decks, templates and votes until it sets its own", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, "Web");
    await owner("PUT", "/api/planning/default-cards", { cards: ["1", "2", "3"] });
    await owner("PUT", "/api/retrospectives/default-template", {
      template: "start-stop-continue",
    });

    // Nothing is set: the team starts what the whole organisation does.
    assert.deepEqual((await settingsOf(owner, team)).organisation, {
      cards: ["1", "2", "3"],
      retroTemplate: "start-stop-continue",
      retroVotes: 3,
    });
    assert.deepEqual(
      await cardsOf(owner, await startSession(owner, { teamId: team })),
      ["1", "2", "3"],
    );
    const inherited = await retroOf(owner, await startRetro(owner, { teamId: team }));
    assert.equal(inherited.votesPerPerson, 3);
    assert.deepEqual(columnKeys(inherited), ["start", "stop", "continue"]);

    // The team sets its own.
    assert.equal(
      (
        await saveSettings(owner, team, {
          cards: ["S", "M", "L"],
          retroTemplate: "sailboat",
          retroVotes: 5,
        })
      ).statusCode,
      204,
    );
    assert.deepEqual(
      await cardsOf(owner, await startSession(owner, { teamId: team })),
      ["S", "M", "L"],
    );
    const own = await retroOf(owner, await startRetro(owner, { teamId: team }));
    assert.equal(own.votesPerPerson, 5);
    assert.deepEqual(columnKeys(own), ["wind", "anchors", "rocks", "island"]);
    // What the start forms show for the team.
    assert.deepEqual(
      (await owner("GET", `/api/planning/default-cards?team=${team}`)).json(),
      { cards: ["S", "M", "L"] },
    );
    assert.deepEqual(
      (
        await owner("GET", `/api/retrospectives/start-defaults?team=${team}`)
      ).json(),
      { template: "sailboat", votes: 5, isPrivate: false },
    );

    // A meeting for no team still uses the organisation's.
    assert.deepEqual(await cardsOf(owner, await startSession(owner)), [
      "1",
      "2",
      "3",
    ]);
    assert.equal((await retroOf(owner, await startRetro(owner))).votesPerPerson, 3);
    assert.deepEqual(
      (await owner("GET", "/api/retrospectives/start-defaults")).json(),
      { template: "start-stop-continue", votes: 3, isPrivate: false },
    );

    // The person starting a meeting can still choose otherwise for that one.
    assert.deepEqual(
      await cardsOf(
        owner,
        await startSession(owner, { teamId: team, cards: ["1", "5"] }),
      ),
      ["1", "5"],
    );
    const chosen = await retroOf(
      owner,
      await startRetro(owner, {
        teamId: team,
        template: "went-well",
        votesPerPerson: 2,
      }),
    );
    assert.equal(chosen.votesPerPerson, 2);
    assert.deepEqual(columnKeys(chosen), columnKeys(
      await retroOf(owner, await startRetro(owner, { template: "went-well" })),
    ));

    // Going back to the organisation's default, one setting at a time.
    await saveSettings(owner, team, { cards: ["S", "M", "L"] });
    const back = await settingsOf(owner, team);
    assert.deepEqual(
      [back.cards, back.retroTemplate, back.retroVotes],
      [["S", "M", "L"], null, null],
    );
    const afterwards = await retroOf(owner, await startRetro(owner, { teamId: team }));
    assert.equal(afterwards.votesPerPerson, 3);
    assert.deepEqual(columnKeys(afterwards), ["start", "stop", "continue"]);
    await saveSettings(owner, team);
    assert.deepEqual(
      await cardsOf(owner, await startSession(owner, { teamId: team })),
      ["1", "2", "3"],
    );

    // A team that follows the organisation follows its changes too.
    await owner("PUT", "/api/planning/default-cards", { cards: ["2", "4"] });
    assert.deepEqual(
      await cardsOf(owner, await startSession(owner, { teamId: team })),
      ["2", "4"],
    );
  });

  test("meetings that already exist keep what they started with", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, "Web");
    await saveSettings(owner, team, {
      cards: ["1", "2"],
      retroTemplate: "sailboat",
      retroVotes: 4,
    });
    const session = await startSession(owner, { teamId: team });
    const retro = await startRetro(owner, { teamId: team });
    const before = await retroOf(owner, retro);

    await saveSettings(owner, team, {
      cards: ["S", "M"],
      retroTemplate: "start-stop-continue",
      retroVotes: 1,
    });
    assert.deepEqual(await cardsOf(owner, session), ["1", "2"]);
    const after = await retroOf(owner, retro);
    assert.equal(after.votesPerPerson, 4);
    assert.deepEqual(after.columns, before.columns);

    await saveSettings(owner, team);
    assert.deepEqual(await cardsOf(owner, session), ["1", "2"]);
    assert.equal((await retroOf(owner, retro)).votesPerPerson, 4);
  });

  test("only owners, admins and the team's own admins can see or change the settings", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const admin = await join(owner, "admin@example.com", "admin");
    const teamAdmin = await join(owner, "lead@example.com");
    const web = await createTeam(owner, "Web");
    const other = await createTeam(owner, "Other");
    await owner("PUT", `/api/teams/${web}/members/${await userIdOf(teamAdmin)}`, {
      role: "admin",
    });
    await owner("PUT", `/api/teams/${web}/members/${await userIdOf(member)}`, {});

    const flags = async (call: Visitor) =>
      Object.fromEntries(
        (
          (await call("GET", "/api/teams")).json().teams as {
            id: string;
            canManageSettings: boolean;
          }[]
        ).map((team) => [team.id, team.canManageSettings]),
      );
    assert.deepEqual(await flags(owner), { [web]: true, [other]: true });
    assert.deepEqual(await flags(admin), { [web]: true, [other]: true });
    assert.deepEqual(await flags(teamAdmin), { [web]: true, [other]: false });
    // Being in the team is not enough.
    assert.deepEqual(await flags(member), { [web]: false, [other]: false });

    for (const allowed of [owner, admin, teamAdmin]) {
      assert.equal(
        (await saveSettings(allowed, web, { retroVotes: 6 })).statusCode,
        204,
      );
      assert.equal((await settingsOf(allowed, web)).retroVotes, 6);
    }
    for (const [who, teamId] of [
      [member, web],
      [teamAdmin, other],
      [member, other],
    ] as const) {
      assert.equal(
        (await saveSettings(who, teamId, { retroVotes: 2 })).statusCode,
        403,
      );
      assert.equal(
        (await who("GET", `/api/teams/${teamId}/settings`)).statusCode,
        403,
      );
    }
    assert.equal((await settingsOf(owner, other)).retroVotes, null);
    assert.equal((await settingsOf(owner, web)).retroVotes, 6);
  });

  test("settings that cannot be used are refused, and another organisation's team is not found", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, "Web");
    for (const bad of [
      { retroVotes: 0 },
      { retroVotes: 21 },
      { retroVotes: 1.5 },
      { retroTemplate: "nonsense" },
      { retroTemplate: "custom" },
      { cards: ["1", "1"] },
    ]) {
      assert.equal(
        (
          await owner("PUT", `/api/teams/${team}/settings`, {
            ...settings(),
            ...bad,
          })
        ).statusCode,
        400,
        JSON.stringify(bad),
      );
    }
    assert.equal(
      (await owner("PUT", `/api/teams/${team}/settings`, { retroVotes: 3 }))
        .statusCode,
      400,
    );

    const stranger = await outsider();
    assert.equal((await saveSettings(stranger, team)).statusCode, 400);
    assert.equal(
      (await stranger("GET", `/api/teams/${team}/settings`)).statusCode,
      400,
    );
    assert.equal(
      (await stranger("GET", `/api/planning/default-cards?team=${team}`))
        .statusCode,
      400,
    );
  });

  test("a team's tracker default is where its retrospectives send action items, with the organisation's as the fallback", async () => {
    const linear = pretendLinear();
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, "Web");

    // Without a connection there is nothing to choose from.
    assert.equal(
      (await saveSettings(owner, team, { linear: engineering })).statusCode,
      400,
    );
    assert.equal(
      (await owner("PUT", "/api/trackers/linear", { token: LINEAR_KEY }))
        .statusCode,
      200,
    );
    // Linear only knows the teams it lists.
    assert.equal(
      (
        await saveSettings(owner, team, {
          linear: destination("missing", "Gone"),
        })
      ).statusCode,
      400,
    );

    const orgRetro = await startRetro(owner);
    const teamRetro = await startRetro(owner, { teamId: team });
    const sendTo = async (id: string) => (await retroOf(owner, id)).sendTo[0]!;
    // Nobody has chosen anywhere: the team falls back to the organisation, which has none yet.
    assert.deepEqual(await sendTo(teamRetro), {
      provider: "linear",
      destination: null,
    });

    // The organisation chooses Design; the team falls back to it.
    await owner("POST", `/api/retrospectives/${orgRetro}/send-destination`, {
      provider: "linear",
      destination: design,
    });
    assert.deepEqual((await sendTo(teamRetro)).destination, design);

    // The team chooses Engineering: its retrospectives go there, the organisation's still do not.
    assert.equal(
      (await saveSettings(owner, team, { linear: engineering })).statusCode,
      204,
    );
    assert.deepEqual((await sendTo(teamRetro)).destination, engineering);
    assert.deepEqual((await sendTo(orgRetro)).destination, design);

    for (const [id, title] of [
      [teamRetro, "Team item"],
      [orgRetro, "Organisation item"],
    ] as const) {
      await toDiscussion(owner, id);
      await owner("POST", `/api/retrospectives/${id}/actions`, { title });
      assert.equal(
        (
          await owner("POST", `/api/retrospectives/${id}/send-all`, {
            provider: "linear",
          })
        ).statusCode,
        204,
      );
    }
    assert.deepEqual(linear.created, [
      { teamId: ENGINEERING, title: "Team item" },
      { teamId: DESIGN, title: "Organisation item" },
    ]);

    // Choosing the organisation's default again.
    await saveSettings(owner, team);
    assert.deepEqual((await sendTo(teamRetro)).destination, design);
  });

  test("a team's tracker default that no longer exists in the tracker falls back to the organisation's", async () => {
    const linear = pretendLinear();
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, "Web");
    await owner("PUT", "/api/trackers/linear", { token: LINEAR_KEY });
    const retro = await startRetro(owner, { teamId: team });
    await owner("POST", `/api/retrospectives/${retro}/send-destination`, {
      provider: "linear",
      destination: design,
    });
    await saveSettings(owner, team, { linear: engineering });
    assert.equal((await settingsOf(owner, team)).gone.linear, false);

    // Engineering is deleted in Linear.
    linear.teams.splice(0, 1);
    assert.equal((await settingsOf(owner, team)).gone.linear, true);
    await toDiscussion(owner, retro);
    await owner("POST", `/api/retrospectives/${retro}/actions`, {
      title: "Still sent",
    });
    // Sending is not an error: it goes to the organisation's default.
    assert.equal(
      (
        await owner("POST", `/api/retrospectives/${retro}/send-all`, {
          provider: "linear",
        })
      ).statusCode,
      204,
    );
    assert.deepEqual(linear.created, [{ teamId: DESIGN, title: "Still sent" }]);
  });

  test("the import picker is told the team's default for a meeting of that team", async () => {
    pretendLinear();
    const { owner } = await organisationWithMember(selfHosted);
    const team = await createTeam(owner, "Web");
    await owner("PUT", "/api/trackers/linear", { token: LINEAR_KEY });
    await saveSettings(owner, team, { linear: design });

    const inTeam = await startSession(owner, { teamId: team });
    const outside = await startSession(owner);
    const ask = async (call: Visitor, provider: string, id: string) =>
      (
        await call(
          "GET",
          `/api/trackers/${provider}/team-default?meeting=/api/planning/sessions/${id}/import`,
        )
      ).json();
    assert.deepEqual(await ask(owner, "linear", inTeam), design);
    assert.equal(await ask(owner, "linear", outside), null);
    // Jira was not chosen for the team.
    assert.equal(await ask(owner, "jira", inTeam), null);
    // Another organisation's meeting is not found.
    const stranger = await outsider();
    assert.equal(await ask(stranger, "linear", inTeam), null);
  });

  test("an organisation with no teams starts meetings as before", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    assert.deepEqual(await cardsOf(owner, await startSession(owner)), [
      "0",
      "1",
      "2",
      "3",
      "5",
      "8",
      "13",
      "21",
    ]);
    assert.equal((await retroOf(owner, await startRetro(owner))).votesPerPerson, 3);
  });
});
