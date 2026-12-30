import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capturePrivateLocalConfigRoot } from "@fungi.computer/truffle";
import type { PrivateLocalLinks } from "@fungi.computer/truffle/service";
import { serve } from "bun";
import { test } from "bun:test";
import { runLinkCommand, type LinkCommandInput } from "../src/link-command.js";

const scope =
  "openid profile email offline_access models:invoke agents:use computer:execute git:tracker billing:read";
const acme = { teamId: "team_acme", handle: "acme", name: "Acme" };
const beta = { teamId: "team_beta", handle: "beta", name: "Beta" };
const reviewer = {
  agentId: "local_store_reviewer",
  name: "Reviewer",
  mode: "workspace",
} as const;
const builder = {
  agentId: "local_store_builder",
  name: "Builder",
  mode: "full-access",
} as const;
const linkTo = (
  team: typeof acme,
  fields: Partial<PrivateLocalLinks["links"][number]> = {},
) => ({
  origin: "https://hub.example",
  teamId: team.teamId,
  invocationRoot: "/work",
  machineLabel: "laptop",
  openToTeam: false,
  joined: true,
  connected: true,
  agents: [{ agentId: reviewer.agentId, name: "Reviewer", paused: false }],
  waiting: 0,
  reachable: [{ agentId: "agent_far", name: "Foreman" }],
  ...fields,
});

/** One signed-in person whose service answers from `links`. */
async function area(teams: readonly (typeof acme)[], hubStatus = 200) {
  const home = await mkdtemp(join(tmpdir(), "fungi-link-command-"));
  const hub = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json(
        { kind: "accepted", items: teams, nextCursor: null },
        { status: hubStatus },
      ),
  });
  const configRoot = capturePrivateLocalConfigRoot(home);
  await mkdir(join(home, ".config", "fungi"), { recursive: true });
  await writeFile(
    configRoot.credentialPath,
    JSON.stringify({
      fungi: {
        type: "oauth",
        access: "fixture-access",
        refresh: "fixture-refresh",
        expires: Date.now() + 3_600_000,
        issuer: hub.url.origin,
        tokens: { scope },
      },
    }),
    { mode: 0o600 },
  );
  const saved: PrivateLocalLinks = { agents: [reviewer, builder], links: [] };
  const calls: unknown[] = [];
  const run = async (input: Partial<LinkCommandInput> = {}) => {
    let output = "";
    await runLinkCommand({
      positionals: [],
      team: undefined,
      agents: [],
      wholeTeam: false,
      yes: false,
      root: "/work",
      computer: "laptop",
      links: {
        read: () => Promise.resolve(saved),
        join: (request) => {
          calls.push({ join: request });
          saved.links.push(linkTo(acme));
          return Promise.resolve();
        },
        remove: (request) => {
          calls.push({ remove: request });
          return Promise.resolve();
        },
      },
      configRoot,
      host: {
        signIn: () => Promise.reject(new Error("unexpected sign-in")),
        approve: (issuer, link) => {
          calls.push({ approve: issuer, link });
          return Promise.resolve();
        },
      },
      cli: undefined,
      stdout: {
        write: (text) => {
          output += text;
        },
      },
      connectMs: 0,
      ...input,
    });
    return output;
  };
  return {
    saved,
    calls,
    run,
    origin: hub.url.origin,
    async cleanup() {
      await hub.stop(true);
      await rm(home, { recursive: true, force: true });
    },
  };
}

/** A person who picks these answers in turn. */
function person(picks: readonly string[], agree: boolean) {
  const asked: string[] = [];
  const left = [...picks];
  const cli: NonNullable<LinkCommandInput["cli"]> = {
    select: ({ message, options }) => {
      asked.push(message);
      const wanted = left.shift();
      const option = options.find(
        ({ label }) => wanted !== undefined && label?.includes(wanted),
      );
      if (option === undefined) throw new Error(`No option ${String(wanted)}`);
      return Promise.resolve(option.value);
    },
    confirm: ({ message }) => {
      asked.push(message);
      return Promise.resolve(agree);
    },
  };
  return { cli, asked };
}

test("without a terminal, every missing choice stops it before anything is linked", async () => {
  const here = await area([acme, beta]);
  try {
    const missing = /needs --agent <id> and --yes/u;
    await assert.rejects(here.run(), missing);
    await assert.rejects(here.run({ agents: [reviewer.agentId] }), missing);
    await assert.rejects(here.run({ yes: true }), missing);
    await assert.rejects(
      here.run({ agents: [reviewer.agentId], yes: true }),
      /several Teams\. Run fungi link --team <handle> with one of: acme, beta\./u,
    );
    await assert.rejects(
      here.run({ agents: ["nobody"], team: "acme", yes: true }),
      /This folder has no Agent nobody\./u,
    );
    assert.deepEqual(here.calls, []);
  } finally {
    await here.cleanup();
  }
});

test("flags link only the named Agent, and still say what that allows", async () => {
  const here = await area([acme]);
  try {
    const output = await here.run({ agents: ["Builder"], yes: true });
    assert.match(output, / {2}Builder · Full access\n/u);
    assert.doesNotMatch(output, /Reviewer · /u);
    assert.match(
      output,
      /Only you can send them work, from a conversation where nobody else wrote\./u,
    );
    assert.match(
      output,
      /Work that began with somebody outside the Team never comes here\./u,
    );
    assert.match(output, /Full access runs commands without a sandbox\./u);
    assert.match(output, /Read only is not a limit on the whole folder/u);
    assert.match(output, /even one you did not link/u);
    assert.match(output, /even when other people shaped them/u);
    assert.match(output, /Removing the link does not sign the terminal out/u);
    assert.match(output, /waits up to seven days/u);
    assert.doesNotMatch(output, /mesh|enrol|device/iu);
    // A person approves on the Hub before anything is joined, and --yes alone
    // never opens the computer to the Team.
    assert.deepEqual(here.calls, [
      {
        approve: here.origin,
        // The page shows what is linked, in the words printed above.
        link: {
          teamId: "team_acme",
          machineLabel: "laptop",
          openToTeam: false,
          agents: [{ name: "Builder", mode: "full-access" }],
        },
      },
      {
        join: {
          invocationRoot: "/work",
          origin: here.origin,
          teamId: "team_acme",
          machineLabel: "laptop",
          agents: [builder.agentId],
        },
      },
    ]);
  } finally {
    await here.cleanup();
  }
});

test("opening to the whole Team is its own flag or its own answer", async () => {
  const flagged = await area([acme]);
  const asked = await area([acme]);
  try {
    const output = await flagged.run({
      agents: ["Reviewer"],
      yes: true,
      wholeTeam: true,
    });
    assert.match(
      output,
      /Every member of Acme can send them work, through any Agent of the Team\. You are not asked first\./u,
    );
    assert.match(output, /reaching your personal linked computers too/u);
    const { cli } = person(["Reviewer", "Done", "Every member"], true);
    await asked.run({ cli });
    for (const { calls } of [flagged, asked]) {
      assert.partialDeepStrictEqual(calls[0], { link: { openToTeam: true } });
      assert.partialDeepStrictEqual(calls[1], { join: { openToTeam: true } });
    }
  } finally {
    await flagged.cleanup();
    await asked.cleanup();
  }
});

test("a person starts with no Agent chosen, and may still say no", async () => {
  const here = await area([acme]);
  try {
    assert.equal(
      await here.run({ cli: person(["Done"], true).cli }),
      "No Agent chosen. Nothing was linked.\n",
    );
    const declines = person(
      ["Reviewer", "Builder", "Builder", "Done", "Only me"],
      false,
    );
    await assert.rejects(
      here.run({ cli: declines.cli }),
      /Nothing was changed\./u,
    );
    assert.equal(
      declines.asked[0],
      "Which Agents may Acme reach? None is chosen.",
    );
    assert.equal(declines.asked.at(-1), "Link Reviewer to Acme?");
    assert.deepEqual(here.calls, []);
  } finally {
    await here.cleanup();
  }
});

test("a computer already linked to the Team is told how to change it", async () => {
  const here = await area([acme]);
  try {
    here.saved.links.push(linkTo(acme));
    await assert.rejects(
      here.run({ agents: ["Builder"], yes: true }),
      /already linked to Acme: Reviewer, from \/work\. To change that, run fungi link remove first\./u,
    );
    assert.deepEqual(here.calls, []);
  } finally {
    await here.cleanup();
  }
});

test("status shows each link, who it reaches and what still waits", async () => {
  const here = await area([acme, beta]);
  try {
    assert.match(await here.run({ positionals: ["status"] }), /not linked/u);
    here.saved.links.push(
      linkTo(acme, { waiting: 2 }),
      linkTo(beta, {
        connected: false,
        reachable: [],
        openToTeam: true,
        agents: [{ agentId: "one", name: "Reviewer", paused: true }],
      }),
    );
    assert.equal(
      await here.run({ positionals: ["status"] }),
      [
        "This computer: laptop",
        "",
        "Acme · connected",
        "  Folder: /work",
        "  Linked: Reviewer",
        "  Takes work from: only you, where nobody else wrote; never from outside the Team",
        "  Can send work to: Foreman",
        "  Waiting for a computer that is off: 2 messages",
        "",
        "Beta · not connected",
        "  Folder: /work",
        "  Linked: Reviewer",
        "  Takes work from: every member of the Team; never from outside the Team",
        "  Taking no work: Reviewer. The permission mode is wider than you approved. Run fungi link remove, then fungi link.",
        "",
      ].join("\n"),
    );
  } finally {
    await here.cleanup();
  }
});

test("status says why a Team shows by id when the Hub cannot be asked", async () => {
  const here = await area([acme], 503);
  try {
    here.saved.links.push(linkTo(acme));
    const said = await here.run({ positionals: ["status"] });
    assert.match(said, /Team names could not be read: /u);
    assert.match(said, /team_acme · connected/u);
    await assert.rejects(
      here.run({ positionals: ["remove"], team: "acme", yes: true }),
      /not linked to acme\. Team names could not be read: /u,
    );
  } finally {
    await here.cleanup();
  }
});

test("remove needs a yes, and a Team when there are several", async () => {
  const here = await area([acme, beta]);
  const positionals = ["remove"];
  try {
    here.saved.links.push(linkTo(acme), linkTo(beta));
    await assert.rejects(
      here.run({ positionals, yes: true }),
      /with one of: acme, beta\./u,
    );
    await assert.rejects(
      here.run({ positionals, team: "beta" }),
      /run fungi link remove --yes/u,
    );
    await assert.rejects(
      here.run({ positionals, team: "beta", cli: person([], false).cli }),
      /Nothing was changed\./u,
    );
    assert.deepEqual(here.calls, []);
    assert.match(
      await here.run({ positionals, team: "beta", yes: true }),
      /no longer linked to Beta\./u,
    );
    assert.deepEqual(here.calls, [
      { remove: { origin: "https://hub.example", teamId: "team_beta" } },
    ]);
  } finally {
    await here.cleanup();
  }
});
