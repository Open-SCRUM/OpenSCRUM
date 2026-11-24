import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { RetrospectiveState, TeamsInfo } from "@openscrum/shared";
import {
  createOrganisation,
  db,
  hosted,
  listMembers,
  organisationWithMember,
  removeMember,
  selfHosted,
  signUp,
  sql,
  visitor,
  type Visitor,
} from "./testing.ts";

const userIdOf = async (call: Visitor) =>
  (await call("GET", "/api/auth/get-session")).json().user.id as string;

const teamsOf = async (call: Visitor) =>
  (await call("GET", "/api/teams")).json() as TeamsInfo;

/** Creates a team as `call` and returns its id. */
async function createTeam(call: Visitor, name: string, key?: string) {
  const response = await call("POST", "/api/teams", { name, key });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const addToTeam = (
  call: Visitor,
  teamId: string,
  userId: string,
  role?: "admin" | "member",
) =>
  call("PUT", `/api/teams/${teamId}/members/${userId}`, role ? { role } : {});

/** Someone who joins the organisation of `owner` by invitation, as a member or an admin. */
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

/** Starts a meeting of `kind` and returns its id. */
async function start(
  call: Visitor,
  kind: "planning/sessions" | "retrospectives" | "refinements",
  body: object,
) {
  const response = await call("POST", `/api/${kind}`, {
    name: "Sprint 12",
    ...body,
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().id as string;
}

const listed = async (call: Visitor, path: string, query = "") =>
  (await call("GET", `/api/${path}${query}`)).json() as {
    id: string;
    teamId: string | null;
  }[];

const kinds = [
  { name: "planning poker", path: "planning/sessions" },
  { name: "retrospectives", path: "retrospectives" },
  { name: "refinement", path: "refinements" },
] as const;

describe("teams", () => {
  test("owners and admins create, rename and delete teams; members cannot", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const admin = await join(owner, "admin@example.com", "admin");

    assert.deepEqual((await teamsOf(owner)).teams, []);
    assert.equal(
      (await member("POST", "/api/teams", { name: "Web" })).statusCode,
      403,
    );
    const id = await createTeam(admin, "Web", "web");

    const [team] = (await teamsOf(member)).teams;
    assert.equal(team!.key, "WEB", "the key is kept in capitals");
    assert.equal(team!.canManage, false);
    assert.equal((await teamsOf(owner)).teams[0]!.canManage, true);

    assert.equal(
      (await member("PUT", `/api/teams/${id}`, { name: "Mine" })).statusCode,
      403,
    );
    assert.equal(
      (await owner("PUT", `/api/teams/${id}`, { name: "Website", key: null }))
        .statusCode,
      204,
    );
    assert.deepEqual(
      (await teamsOf(member)).teams.map(({ name, key }) => ({ name, key })),
      [{ name: "Website", key: null }],
    );
    assert.equal((await member("DELETE", `/api/teams/${id}`)).statusCode, 403);
    assert.equal((await admin("DELETE", `/api/teams/${id}`)).statusCode, 204);
    assert.deepEqual((await teamsOf(owner)).teams, []);
  });

  test("keys are 2 to 10 letters or digits and unique in the organisation", async () => {
    const { owner } = await organisationWithMember(selfHosted);
    for (const key of ["A", "TOOLONGKEY1", "W-B", "W B"]) {
      assert.equal(
        (await owner("POST", "/api/teams", { name: "Web", key })).statusCode,
        400,
        key,
      );
    }
    assert.equal(
      (await owner("POST", "/api/teams", { name: "  " })).statusCode,
      400,
    );
    const web = await createTeam(owner, "Web", "WEB");
    assert.equal(
      (await owner("POST", "/api/teams", { name: "Other", key: "web" }))
        .statusCode,
      409,
    );
    // Teams without a key never clash, and a team can keep its own key.
    await createTeam(owner, "One");
    await createTeam(owner, "Two");
    assert.equal(
      (await owner("PUT", `/api/teams/${web}`, { name: "Web 2", key: "WEB" }))
        .statusCode,
      204,
    );
  });

  test("a person can be in any number of teams", async () => {
    const { owner, member } = await organisationWithMember(selfHosted);
    const memberId = await userIdOf(member);
    const web = await createTeam(owner, "Web");
    const api = await createTeam(owner, "API");
    assert.equal((await addToTeam(owner, web, memberId)).statusCode, 204);
    assert.equal((await addToTeam(owner, api, memberId)).statusCode, 204);
    // Adding again changes nothing.
    assert.equal((await addToTeam(owner, api, memberId)).statusCode, 204);
    const { teams } = await teamsOf(member);
    assert.deepEqual(
      teams.map((team) => team.members.map((person) => person.userId)),
      [[memberId], [memberId]],
    );
  });

  describe("who can change a team’s members", () => {
    test("owners and admins can change any team", async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const admin = await join(owner, "admin@example.com", "admin");
      const memberId = await userIdOf(member);
      const web = await createTeam(owner, "Web");
      assert.equal(
        (await addToTeam(admin, web, memberId, "admin")).statusCode,
        204,
      );
      assert.equal((await teamsOf(member)).teams[0]!.canManageMembers, true);
      assert.equal(
        (await admin("DELETE", `/api/teams/${web}/members/${memberId}`))
          .statusCode,
        204,
      );
      assert.equal((await teamsOf(member)).teams[0]!.canManageMembers, false);
    });

    test("a team admin manages only their own team, and only its plain members", async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const other = await join(owner, "other@example.com");
      const [memberId, otherId] = [
        await userIdOf(member),
        await userIdOf(other),
      ];
      const web = await createTeam(owner, "Web");
      const api = await createTeam(owner, "API");
      await addToTeam(owner, web, memberId, "admin");

      // Their own team: add and remove plain members.
      assert.equal((await addToTeam(member, web, otherId)).statusCode, 204);
      assert.equal(
        (await member("DELETE", `/api/teams/${web}/members/${otherId}`))
          .statusCode,
        204,
      );
      assert.equal((await addToTeam(member, web, otherId)).statusCode, 204);
      // But not make team admins, nor remove one.
      assert.equal(
        (await addToTeam(member, web, otherId, "admin")).statusCode,
        403,
      );
      assert.equal(
        (await member("DELETE", `/api/teams/${web}/members/${memberId}`))
          .statusCode,
        403,
      );
      // Another team is not theirs, nor are the teams themselves.
      assert.equal((await addToTeam(member, api, otherId)).statusCode, 403);
      assert.equal(
        (await member("DELETE", `/api/teams/${api}/members/${otherId}`))
          .statusCode,
        403,
      );
      assert.equal(
        (await member("PUT", `/api/teams/${web}`, { name: "Mine" })).statusCode,
        403,
      );
      assert.equal(
        (await member("DELETE", `/api/teams/${web}`)).statusCode,
        403,
      );
      assert.equal(
        (await member("POST", "/api/teams", { name: "New" })).statusCode,
        403,
      );

      // A plain team member can change nothing, even in their own team.
      assert.equal((await addToTeam(other, web, otherId)).statusCode, 403);
      assert.equal(
        (await other("DELETE", `/api/teams/${web}/members/${memberId}`))
          .statusCode,
        403,
      );
    });

    test("only people in the organisation can be added", async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const web = await createTeam(owner, "Web");
      const stranger = visitor(hosted);
      await signUp(stranger, "stranger@example.com");
      assert.equal(
        (await addToTeam(owner, web, await userIdOf(stranger))).statusCode,
        404,
      );
      assert.equal((await addToTeam(owner, web, "not-an-id")).statusCode, 404);
    });

    test("someone who leaves the organisation leaves its teams", async () => {
      const { owner, member, memberId } =
        await organisationWithMember(selfHosted);
      const web = await createTeam(owner, "Web");
      await addToTeam(owner, web, await userIdOf(member));
      assert.equal((await removeMember(owner, memberId)).statusCode, 200);
      assert.deepEqual((await teamsOf(owner)).teams[0]!.members, []);
      const [row] = await db.execute(
        sql`select count(*)::int as count from team_members`,
      );
      assert.equal(row!.count, 0);
    });

    test("deleting an account removes the person from their teams", async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const web = await createTeam(owner, "Web");
      const memberId = await userIdOf(member);
      await addToTeam(owner, web, memberId);
      await db.execute(sql`delete from users where id = ${memberId}`);
      assert.deepEqual((await teamsOf(owner)).teams[0]!.members, []);
    });
  });

  describe("organisations", () => {
    async function twoOrganisations() {
      const first = visitor(hosted);
      await signUp(first, "first@example.com");
      await createOrganisation(first, "First");
      const second = visitor(hosted);
      await signUp(second, "second@example.com");
      await createOrganisation(second, "Second");
      return { first, second };
    }

    test("one organisation never sees or uses the teams of another", async () => {
      const { first, second } = await twoOrganisations();
      const team = await createTeam(first, "Web", "WEB");
      assert.deepEqual((await teamsOf(second)).teams, []);

      assert.equal(
        (await second("PUT", `/api/teams/${team}`, { name: "Mine" }))
          .statusCode,
        400,
      );
      assert.equal(
        (await second("DELETE", `/api/teams/${team}`)).statusCode,
        400,
      );
      assert.equal(
        (await addToTeam(second, team, await userIdOf(second))).statusCode,
        400,
      );
      assert.equal((await teamsOf(first)).teams[0]!.name, "Web");

      // The same key can be used in both organisations.
      await createTeam(second, "Web", "WEB");

      // And a meeting cannot be started in, or moved to, another organisation's team.
      for (const { path } of kinds) {
        assert.equal(
          (
            await second("POST", `/api/${path}`, {
              name: "Sprint",
              teamId: team,
            })
          ).statusCode,
          400,
          path,
        );
        const id = await start(second, path, {});
        assert.equal(
          (await second("POST", `/api/${path}/${id}/team`, { teamId: team }))
            .statusCode,
          400,
          path,
        );
        assert.equal(
          (await second("GET", `/api/${path}?team=${team}`)).json().length,
          0,
        );
      }
    });
  });

  describe("meetings", () => {
    for (const { name, path } of kinds) {
      test(`${name} start in a team or the whole organisation, and can be moved`, async () => {
        const { owner, member } = await organisationWithMember(selfHosted);
        const web = await createTeam(owner, "Web", "WEB");
        const api = await createTeam(owner, "API", "API");

        const inWeb = await start(owner, path, { teamId: web });
        const wide = await start(owner, path, {});
        const wideToo = await start(owner, path, { teamId: null });
        assert.deepEqual(
          Object.fromEntries(
            (await listed(owner, path)).map((m) => [m.id, m.teamId]),
          ),
          { [inWeb]: web, [wide]: null, [wideToo]: null },
        );

        // Any member of the organisation can move it, as they can rename it.
        assert.equal(
          (await member("POST", `/api/${path}/${inWeb}/team`, { teamId: api }))
            .statusCode,
          204,
        );
        assert.equal((await listed(owner, path, "?team=" + api))[0]!.id, inWeb);
        assert.equal(
          (await member("POST", `/api/${path}/${inWeb}/team`, { teamId: null }))
            .statusCode,
          204,
        );
        assert.equal((await listed(owner, path, "?team=" + api)).length, 0);
        assert.equal(
          (
            await owner("POST", `/api/${path}/${inWeb}/team`, {
              teamId: "nope",
            })
          ).statusCode,
          400,
        );
      });

      test(`${name} can be filtered by team`, async () => {
        const { owner, member } = await organisationWithMember(selfHosted);
        const web = await createTeam(owner, "Web");
        const api = await createTeam(owner, "API");
        await createTeam(owner, "Empty");
        await addToTeam(owner, web, await userIdOf(member));
        const inWeb = await start(owner, path, { teamId: web });
        const inApi = await start(owner, path, { teamId: api });
        const wide = await start(owner, path, {});
        const ids = async (call: Visitor, query: string) =>
          (await listed(call, path, query)).map((m) => m.id).sort();

        assert.deepEqual(await ids(member, ""), [inWeb, inApi, wide].sort());
        assert.deepEqual(
          await ids(member, "?team=all"),
          [inWeb, inApi, wide].sort(),
        );
        assert.deepEqual(await ids(member, "?team=mine"), [inWeb]);
        assert.deepEqual(await ids(owner, "?team=mine"), []);
        assert.deepEqual(await ids(member, `?team=${api}`), [inApi]);
        assert.equal(
          (await member("GET", `/api/${path}?team=nonsense`)).statusCode,
          400,
        );

        // Archived meetings are filtered the same way.
        assert.equal(
          (await owner("POST", `/api/${path}/${inWeb}/archive`)).statusCode,
          204,
        );
        assert.deepEqual(await ids(member, `?team=${web}&archived=true`), [
          inWeb,
        ]);
        assert.deepEqual(await ids(member, `?team=${api}&archived=true`), []);
      });

      test(`${name} are all visible to every member whatever their team`, async () => {
        const { owner, member } = await organisationWithMember(selfHosted);
        const web = await createTeam(owner, "Web");
        const id = await start(owner, path, { teamId: web });
        assert.equal(
          (await member("GET", `/api/${path}/${id}`)).statusCode,
          200,
        );
      });

      test(`deleting a team keeps its ${name}, which become organisation-wide`, async () => {
        const { owner } = await organisationWithMember(selfHosted);
        const web = await createTeam(owner, "Web");
        const id = await start(owner, path, { teamId: web });
        assert.equal(
          (await owner("DELETE", `/api/teams/${web}`)).statusCode,
          204,
        );
        assert.deepEqual(
          (await listed(owner, path)).map((m) => [m.id, m.teamId]),
          [[id, null]],
        );
      });
    }

    test("an organisation without teams starts and lists meetings as before", async () => {
      const { owner } = await organisationWithMember(selfHosted);
      for (const { path } of kinds) {
        const id = await start(owner, path, {});
        assert.deepEqual(
          (await listed(owner, path)).map((m) => [m.id, m.teamId]),
          [[id, null]],
        );
      }
      assert.equal((await teamsOf(owner)).defaultTeamId, null);
    });

    test("guests join a single session by link whatever its team", async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const web = await createTeam(owner, "Web");
      const id = await start(owner, "planning/sessions", { teamId: web });
      assert.equal(
        (await owner("POST", `/api/planning/sessions/${id}/guest-link`))
          .statusCode,
        204,
      );
      const link = (await owner("GET", `/api/planning/sessions/${id}`)).json()
        .guestLink as string;
      const guest = visitor(selfHosted);
      assert.equal(
        (await guest("POST", `/api/guest/links/${link}/join`, { name: "Gwen" }))
          .statusCode,
        200,
      );
      assert.equal(
        (await guest("GET", `/api/planning/sessions/${id}`)).statusCode,
        200,
      );
      // A guest still has no way to the teams or the lists.
      assert.equal((await guest("GET", "/api/teams")).statusCode, 401);
      assert.equal(
        (await guest("GET", "/api/planning/sessions")).statusCode,
        401,
      );
    });
  });

  describe("the team a new meeting starts in", () => {
    test("is the person’s only team, and none if they are in several or none", async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const memberId = await userIdOf(member);
      const web = await createTeam(owner, "Web");
      const api = await createTeam(owner, "API");
      assert.equal((await teamsOf(member)).defaultTeamId, null);
      await addToTeam(owner, web, memberId);
      assert.equal((await teamsOf(member)).defaultTeamId, web);
      assert.equal((await teamsOf(owner)).defaultTeamId, null);
      await addToTeam(owner, api, memberId);
      assert.equal((await teamsOf(member)).defaultTeamId, null);
    });

    test("is the one they last started a meeting in, of any kind", async () => {
      const { owner, member } = await organisationWithMember(selfHosted);
      const memberId = await userIdOf(member);
      const web = await createTeam(owner, "Web");
      const api = await createTeam(owner, "API");
      await addToTeam(owner, web, memberId);
      await addToTeam(owner, api, memberId);

      await start(member, "planning/sessions", { teamId: web });
      assert.equal((await teamsOf(member)).defaultTeamId, web);
      await start(member, "retrospectives", { teamId: api });
      assert.equal((await teamsOf(member)).defaultTeamId, api);
      // Meetings for the whole organisation, or other people's, do not change it.
      await start(member, "refinements", {});
      await start(owner, "refinements", { teamId: web });
      assert.equal((await teamsOf(member)).defaultTeamId, api);
      // Nor does a team they have left.
      await owner("DELETE", `/api/teams/${api}/members/${memberId}`);
      assert.equal((await teamsOf(member)).defaultTeamId, web);
    });
  });

  describe("the previous retrospective", () => {
    const base = "/api/retrospectives";
    const previousOf = async (call: Visitor, id: string) =>
      ((await call("GET", `${base}/${id}`)).json() as RetrospectiveState)
        .previous?.name ?? null;

    test("is the previous one for the same team", async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const web = await createTeam(owner, "Web");
      const api = await createTeam(owner, "API");
      await start(owner, "retrospectives", { name: "Web 1", teamId: web });
      await start(owner, "retrospectives", { name: "API 1", teamId: api });
      await start(owner, "retrospectives", { name: "Everyone 1" });
      const web2 = await start(owner, "retrospectives", {
        name: "Web 2",
        teamId: web,
      });
      const api2 = await start(owner, "retrospectives", {
        name: "API 2",
        teamId: api,
      });
      const everyone2 = await start(owner, "retrospectives", {
        name: "Everyone 2",
      });
      const web3 = await start(owner, "retrospectives", {
        name: "Web 3",
        teamId: web,
      });

      assert.equal(await previousOf(owner, web2), "Web 1");
      assert.equal(await previousOf(owner, api2), "API 1");
      assert.equal(await previousOf(owner, everyone2), "Everyone 1");
      assert.equal(await previousOf(owner, web3), "Web 2");
    });

    test("is organisation-wide for an organisation-wide one, and follows a moved or deleted team", async () => {
      const { owner } = await organisationWithMember(selfHosted);
      const web = await createTeam(owner, "Web");
      await start(owner, "retrospectives", { name: "Everyone 1" });
      const webOne = await start(owner, "retrospectives", {
        name: "Web 1",
        teamId: web,
      });
      const webTwo = await start(owner, "retrospectives", {
        name: "Web 2",
        teamId: web,
      });
      assert.equal(await previousOf(owner, webTwo), "Web 1");

      // Moved to the whole organisation, it follows the organisation-wide ones.
      assert.equal(
        (await owner("POST", `${base}/${webTwo}/team`, { teamId: null }))
          .statusCode,
        204,
      );
      assert.equal(await previousOf(owner, webTwo), "Everyone 1");
      assert.equal(await previousOf(owner, webOne), null);

      // When the team goes, its retrospectives join the organisation-wide ones.
      await owner("DELETE", `/api/teams/${web}`);
      assert.equal(await previousOf(owner, webTwo), "Web 1");
    });
  });
});
