import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPrivateLocalServiceManager,
  type PrivateLocalLinks,
  type PrivateLocalServiceManager,
} from "@fungi.computer/truffle/service";
import { serve } from "bun";
import { test } from "bun:test";
import { helpFor } from "../src/cli-help.js";
import { runFungiCli } from "../src/cli.js";

const scope =
  "openid profile email offline_access models:invoke agents:use computer:execute git:tracker billing:read";

test("fungi link hands every --agent, the Team and the folder to the service", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-link-cli-"));
  const project = join(home, "project");
  await mkdir(project);
  await mkdir(join(home, ".config", "fungi"), { recursive: true });
  const hub = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json({
        kind: "accepted",
        items: [
          { teamId: "team_acme", handle: "acme", name: "Acme" },
          { teamId: "team_beta", handle: "beta", name: "Beta" },
        ],
        nextCursor: null,
      }),
  });
  const { origin } = hub.url;
  await writeFile(
    join(home, ".config", "fungi", "credentials.json"),
    JSON.stringify({
      fungi: {
        type: "oauth",
        access: "fixture-access",
        refresh: "fixture-refresh",
        expires: Date.now() + 3_600_000,
        issuer: origin,
        tokens: { scope },
      },
    }),
    { mode: 0o600 },
  );
  const saved: PrivateLocalLinks = {
    agents: [
      { agentId: "one", name: "One", mode: "workspace" },
      { agentId: "two", name: "Two", mode: "workspace" },
    ],
    links: [],
  };
  const joins: Parameters<PrivateLocalServiceManager["links"]["join"]>[0][] =
    [];
  const links: PrivateLocalServiceManager["links"] = {
    read: () => Promise.resolve(saved),
    join: (request) => {
      joins.push(request);
      saved.links.push({
        origin,
        teamId: request.teamId,
        invocationRoot: request.invocationRoot,
        machineLabel: request.machineLabel,
        openToTeam: request.openToTeam === true,
        joined: true,
        connected: true,
        agents: saved.agents.map(({ agentId, name }) => ({
          agentId,
          name,
          paused: false,
        })),
        waiting: 0,
        reachable: [],
      });
      return Promise.resolve();
    },
    remove: () => Promise.resolve(),
  };
  const approvals: unknown[] = [];
  const run = async (...args: string[]) => {
    let output = "";
    await runFungiCli(
      args,
      {
        cwd: project,
        interactive: false,
        stdout: {
          write: (chunk: string) => {
            output += chunk;
            return true;
          },
        },
      },
      {
        createServiceManager: () => ({
          ...createPrivateLocalServiceManager(),
          links,
        }),
        signInFungiDevice: (issuer, { link }) => {
          approvals.push([issuer, link]);
          return Promise.resolve();
        },
      },
      home,
    );
    return output;
  };
  try {
    const flags = ["--team", "beta", "--agent", "one", "--agent=two", "--yes"];
    flags.push("--whole-team");
    assert.match(
      await run("link", ...flags),
      /Linked One, Two to Beta\. Connected\./u,
    );
    assert.deepEqual(joins, [
      {
        invocationRoot: project,
        origin,
        teamId: "team_beta",
        machineLabel: hostname(),
        agents: ["one", "two"],
        openToTeam: true,
      },
    ]);
    assert.deepEqual(approvals, [
      [
        origin,
        {
          teamId: "team_beta",
          machineLabel: hostname(),
          openToTeam: true,
          agents: [
            { name: "One", mode: "workspace" },
            { name: "Two", mode: "workspace" },
          ],
        },
      ],
    ]);
    assert.match(await run("link", "status"), /Beta · connected/u);
    await assert.rejects(run("link", "elsewhere"), /Usage: fungi link/u);
    await assert.rejects(run("link", "--model", "x"), /Usage: fungi link/u);
    await assert.rejects(
      run("agents", "list", "--team", "beta"),
      /--team is only valid with link and git-credential/u,
    );
    assert.match(helpFor("link"), /Usage: fungi link/u);
    assert.match(helpFor(undefined), /fungi link \[status\|remove\]/u);
  } finally {
    await hub.stop(true);
    await rm(home, { recursive: true, force: true });
  }
});
