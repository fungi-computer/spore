import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { capturePrivateLocalConfigRoot } from "@fungi.computer/truffle";
import { createPrivateLocalServiceManager } from "@fungi.computer/truffle/service";
import { serve } from "bun";
import { test } from "bun:test";
import { z } from "zod";
import { runFungiCli } from "../src/cli.js";
import { useFolderEndpoint } from "../src/folder-team.js";
import { createParakeetInteractions } from "@fungi.computer/parakeet/headless";
import type { WhistlePresenter } from "@fungi.computer/whistle";
import { teamSlashCommand } from "../src/team-command.js";

const scope =
  "openid profile email offline_access models:invoke agents:use computer:execute git:tracker billing:read";
const acme = { teamId: "team_acme", handle: "acme", name: "Acme" };
const beta = { teamId: "team_beta", handle: "beta", name: "Beta" };
const rpcSchema = z.looseObject({
  method: z.string(),
  id: z.union([z.string(), z.number()]).optional(),
});

type HubFault = {
  teamCall: boolean;
  /** Sees what is saved while the Hub answers the Team call. */
  onTeamCall?: () => Promise<void>;
  leaveAfterCall: boolean;
};

type ServiceState = {
  running: boolean;
  refusal?: string;
  /** The Team the folder's one open Agent uses. */
  uses: string | null;
  signals: (AbortSignal | undefined)[];
};

type RpcResult = Readonly<{
  protocolVersion?: string;
  capabilities?: { tools: Record<string, never> };
  serverInfo?: { name: string; version: string };
  isError?: false;
  content?: readonly { type: "text"; text: string }[];
}>;

/** A loopback Hub: the Team list and the Team MCP's Computer directory. */
function fakeHub(teams: readonly (typeof acme)[]) {
  const listed: string[] = [];
  const fault: HubFault = { teamCall: false, leaveAfterCall: false };
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/v1/teams")
        return Response.json({
          kind: "accepted",
          items: fault.leaveAfterCall && listed.length > 0 ? [] : teams,
          nextCursor: null,
        });
      if (!pathname.endsWith("/mcp") || request.method !== "POST")
        return new Response(null, { status: 405 });
      if (fault.teamCall) return new Response("down", { status: 500 });
      const call = rpcSchema.parse(await request.json());
      if (call.id === undefined) return new Response(null, { status: 202 });
      const answer = (result: RpcResult) =>
        Response.json({ jsonrpc: "2.0", id: call.id, result });
      if (call.method === "initialize")
        return answer({
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fake-hub", version: "1" },
        });
      if (call.method !== "tools/call")
        return Response.json({
          jsonrpc: "2.0",
          id: call.id,
          error: { code: -32601, message: "not offered" },
        });
      await fault.onTeamCall?.();
      listed.push(pathname);
      const computer = (name: string) => ({
        computerId: `computer_${name}`,
        name,
        kind: "hosted",
        size: "small",
      });
      return answer({
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              computers: [computer("one"), computer("two")],
              nextOffset: null,
            }),
          },
        ],
      });
    },
  });
  return {
    origin: server.url.origin,
    listed,
    fault,
    stop: () => server.stop(true),
  };
}

async function scratch(teams: readonly (typeof acme)[]) {
  const root = await mkdtemp(join(tmpdir(), "fungi-folder-team-"));
  const home = join(root, "home");
  const project = join(root, "project");
  const credentialPath = join(home, ".config", "fungi", "credentials.json");
  await mkdir(join(home, ".config", "fungi"), { recursive: true });
  await mkdir(project);
  const hub = fakeHub(teams);
  const signIn = async (
    fields: Readonly<{
      scope?: string;
      team?: typeof acme;
      clientId?: string;
    }> = {},
  ) => {
    await writeFile(
      credentialPath,
      JSON.stringify({
        fungi: {
          type: "oauth",
          access: "fixture-access",
          refresh: "fixture-refresh",
          expires: Date.now() + 3_600_000,
          issuer: hub.origin,
          tokens: { scope: fields.scope ?? scope },
          clientId: fields.clientId,
          team: fields.team,
        },
      }),
      { mode: 0o600 },
    );
  };
  const applied: string[] = [];
  const service: ServiceState = { running: false, uses: null, signals: [] };
  const savedFile = () =>
    readFile(join(project, ".fungi", "team-mcp.json"), "utf8").then(
      (text) => z.object({ endpoint: z.string() }).parse(JSON.parse(text)),
      () => undefined,
    );
  const run = async (
    args: readonly string[],
    io: Parameters<typeof runFungiCli>[1] = {},
    overrides: Parameters<typeof runFungiCli>[2] = {},
  ) => {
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
        ...io,
      },
      {
        createServiceManager: () => fakeService(),
        browserAvailable: () => true,
        signInFungi: () => Promise.reject(new Error("unexpected sign-in")),
        ...overrides,
      },
      home,
    );
    return output;
  };
  const fakeService = () => ({
    ...createPrivateLocalServiceManager(),
    folderTeams: async (
      folder: string,
      request: Readonly<{ apply: boolean; signal?: AbortSignal | undefined }>,
    ) => {
      if (!service.running) return [];
      if (request.apply) {
        service.signals.push(request.signal);
        if (service.refusal !== undefined) throw new Error(service.refusal);
        applied.push(folder);
        service.uses = (await savedFile())?.endpoint ?? null;
      }
      return [service.uses];
    },
  });
  const saved = async () =>
    z
      .object({ endpoint: z.string() })
      .parse(
        JSON.parse(
          await readFile(join(project, ".fungi", "team-mcp.json"), "utf8"),
        ),
      ).endpoint;
  const payer = async () =>
    z
      .looseObject({
        fungi: z.looseObject({
          team: z.looseObject({ teamId: z.string() }).optional(),
        }),
      })
      .parse(JSON.parse(await readFile(credentialPath, "utf8"))).fungi.team
      ?.teamId;
  return {
    root,
    home,
    project,
    hub,
    signIn,
    run,
    saved,
    payer,
    applied,
    service,
    fakeService,
    async cleanup() {
      await hub.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const endpointOf = (origin: string, team: typeof acme) =>
  `${origin}/api/teams/${team.teamId}/mcp`;

test("one Team is chosen, saved, applied, called, then becomes the payer", async () => {
  const area = await scratch([acme]);
  try {
    await area.signIn();
    area.service.running = true;
    const payerWhileCalled: (string | undefined)[] = [];
    area.hub.fault.onTeamCall = async () => {
      payerWhileCalled.push(await area.payer());
    };
    assert.equal(
      await area.run(["team"]),
      "Connected to Acme. 2 Computers. Acme pays for models.\n",
    );
    assert.equal(await area.saved(), endpointOf(area.hub.origin, acme));
    assert.deepEqual(payerWhileCalled, [undefined]);
    assert.equal(await area.payer(), acme.teamId);
    assert.deepEqual(area.applied, [area.project]);
    assert.deepEqual(area.hub.listed, ["/api/teams/team_acme/mcp"]);
  } finally {
    await area.cleanup();
  }
});

test("a handle picks among several Teams and never moves the payer", async () => {
  const area = await scratch([acme, beta]);
  try {
    await area.signIn({ team: acme });
    assert.equal(
      await area.run(["team", "beta"]),
      "Connected to Beta. 2 Computers. Acme pays for models.\n",
    );
    assert.equal(await area.saved(), endpointOf(area.hub.origin, beta));
    assert.equal(await area.payer(), acme.teamId);
    await assert.rejects(
      area.run(["team", "gamma"]),
      /You have no Team gamma\. Your Teams: acme, beta\./u,
    );
    await assert.rejects(
      area.run(["team"]),
      /Run fungi team <handle> with one of: acme, beta\./u,
    );
    assert.equal(await area.saved(), endpointOf(area.hub.origin, beta));
  } finally {
    await area.cleanup();
  }
});

test("several Teams in a terminal open a picker", async () => {
  const area = await scratch([acme, beta]);
  try {
    await area.signIn({ team: acme });
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    let answered = false;
    output.on("data", (chunk: Buffer) => {
      shown += stripVTControlCharacters(chunk.toString());
      if (!answered && shown.includes("Connect this folder to which Team?")) {
        answered = true;
        queueMicrotask(() => input.write("\u001B[B\r"));
      }
    });
    await area.run(["team"], {
      interactive: true,
      stdin: input,
      stdout: output,
    });
    assert.match(shown, /Connected to Beta\./u);
    assert.equal(await area.saved(), endpointOf(area.hub.origin, beta));
  } finally {
    await area.cleanup();
  }
});

test("a grant missing a scope signs in again, and that choice is used", async () => {
  const area = await scratch([acme, beta]);
  try {
    await area.signIn({ scope: "openid models:invoke" });
    const issuers: string[] = [];
    assert.equal(
      await area.run(
        ["team", "beta"],
        {},
        {
          signInFungi: async (issuer) => {
            issuers.push(issuer);
            await area.signIn({ team: acme });
          },
        },
      ),
      "Connected to Beta. 2 Computers. Acme pays for models.\n",
    );
    assert.deepEqual(issuers, [area.hub.origin]);
  } finally {
    await area.cleanup();
  }
});

test("a refused apply says why, names the payer and can be retried", async () => {
  const area = await scratch([acme]);
  try {
    await area.signIn();
    area.service.running = true;
    area.service.refusal = "Agent is closing";
    await assert.rejects(area.run(["team"]), {
      message:
        "Saved, not applied: Agent is closing\nNo Team pays for models yet. Run fungi team to choose one.",
    });
    assert.equal(await area.saved(), endpointOf(area.hub.origin, acme));
    assert.equal(await area.payer(), undefined);
    assert.match(
      await area.run(["status"]),
      /This folder: Acme · saved, not applied yet$/mu,
    );
    delete area.service.refusal;
    // The file already names Acme: it is still applied.
    await useFolderEndpoint(
      area.fakeService,
      area.project,
      endpointOf(area.hub.origin, acme),
    );
    assert.equal(area.service.uses, endpointOf(area.hub.origin, acme));
    assert.match(
      await area.run(["status"]),
      /This folder: Acme · connected$/mu,
    );
  } finally {
    await area.cleanup();
  }
});

test("the payer is named only after the Team has answered", async () => {
  const area = await scratch([acme, beta]);
  try {
    await area.signIn();
    await assert.rejects(area.run(["team", "gamma"]), /no Team gamma/u);
    assert.equal(await area.payer(), undefined);
    area.hub.fault.teamCall = true;
    await assert.rejects(
      area.run(["team", "beta"]),
      /^Error: Saved Beta, but it did not answer: .*\nNo Team pays for models yet\. Run fungi team to choose one\.$/su,
    );
    assert.equal(await area.payer(), undefined);
    area.hub.fault.teamCall = false;
    await area.signIn({ team: acme });
    area.hub.fault.teamCall = true;
    await assert.rejects(
      area.run(["team", "beta"]),
      /\nAcme still pays for models\.$/u,
    );
    area.hub.fault.teamCall = false;
    assert.equal(await area.payer(), acme.teamId);
  } finally {
    await area.cleanup();
  }
});

const unpaid =
  /\nNo Team pays for models yet\. Run fungi team to choose one\.$/u;

test("every way out without a payer says so", async () => {
  const area = await scratch([acme, beta]);
  try {
    await area.signIn();
    await assert.rejects(area.run(["team", "gamma"]), unpaid);
    await assert.rejects(area.run(["team"]), unpaid);
    const input = new PassThrough();
    const output = new PassThrough();
    let cancelled = false;
    output.on("data", (chunk: Buffer) => {
      if (cancelled || !chunk.toString().includes("which Team")) return;
      cancelled = true;
      queueMicrotask(() => input.write("\u0003"));
    });
    await assert.rejects(
      area.run(["team"], { interactive: true, stdin: input, stdout: output }),
      unpaid,
    );
    assert.equal(await area.payer(), undefined);
  } finally {
    await area.cleanup();
  }
});

test("a payer that cannot be saved leaves the folder connected, and says so", async () => {
  const area = await scratch([acme]);
  try {
    await area.signIn();
    area.hub.fault.leaveAfterCall = true;
    await assert.rejects(area.run(["team"]), {
      message:
        "This folder is connected to Acme, but the payer was not saved: You are not a current member of that Team\nNo Team pays for models yet. Run fungi team to choose one.",
    });
    assert.equal(await area.saved(), endpointOf(area.hub.origin, acme));
    assert.equal(await area.payer(), undefined);
  } finally {
    await area.cleanup();
  }
});

test("a first sign-in asks once, saying the Team also pays", async () => {
  const area = await scratch([acme, beta]);
  try {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    let answered = false;
    output.on("data", (chunk: Buffer) => {
      shown += stripVTControlCharacters(chunk.toString());
      if (!answered && shown.includes("It will also pay for Fungi models.")) {
        answered = true;
        queueMicrotask(() => input.write("\r"));
      }
    });
    await area.run(
      ["team"],
      { interactive: true, stdin: input, stdout: output },
      {
        signInFungi: async (_issuer, options) => {
          // Sign-in itself names no payer.
          assert.equal(options.deferPayer, true);
          await area.signIn();
        },
        readFungiStatus: () => Promise.resolve(undefined),
      },
    );
    assert.match(shown, /Connected to Acme\..*Acme pays for models\./su);
    assert.equal(await area.payer(), acme.teamId);
  } finally {
    await area.cleanup();
  }
});

test("a device login signs in again by device code", async () => {
  const area = await scratch([acme]);
  try {
    await area.signIn({ scope: "openid", clientId: "fungi-device" });
    let devices = 0;
    await area.run(
      ["team"],
      {},
      {
        signInFungiDevice: async () => {
          devices += 1;
          await area.signIn({ clientId: "fungi-device" });
        },
      },
    );
    assert.equal(devices, 1);
  } finally {
    await area.cleanup();
  }
});

test("status names a saved address that is not a Team", async () => {
  const area = await scratch([acme]);
  try {
    await area.signIn({ team: acme });
    await area.run(["mcp", "use", `${area.hub.origin}/api/other/mcp`]);
    assert.match(
      await area.run(["status"]),
      /This folder: not connected, run fungi team \(/u,
    );
  } finally {
    await area.cleanup();
  }
});

test("fungi status says whether this folder is connected", async () => {
  const area = await scratch([acme]);
  try {
    await area.signIn({ team: acme });
    const line = async () =>
      (await area.run(["status"]))
        .split("\n")
        .find((text) => text.startsWith("This folder:"));
    assert.equal(await line(), "This folder: not connected, run fungi team");
    await area.run(["team"]);
    assert.equal(await line(), "This folder: Acme · connected");
    await area.hub.stop();
    assert.equal(await line(), "This folder: can't check, offline");
  } finally {
    await area.cleanup();
  }
});

test("/team connects for a person and refuses anyone else", async () => {
  const area = await scratch([acme, beta]);
  try {
    await area.signIn({ team: acme });
    const command = teamSlashCommand(
      area.project,
      area.fakeService(),
      capturePrivateLocalConfigRoot(area.home),
    );
    await assert.rejects(async () => {
      await command.handler({ origin: "agent" });
    }, /needs a person/u);
    const notices: string[] = [];
    area.service.running = true;
    const { signal } = new AbortController();
    await command.handler({
      origin: "keyboard",
      interaction: {
        signal,
        // SAFETY: The command asks only the one choice question.
        prompt: (() => Promise.resolve(beta.teamId)) as NonNullable<
          Parameters<typeof command.handler>[0]["interaction"]
        >["prompt"],
        notify: (notice) => {
          if ("message" in notice) notices.push(notice.message ?? "");
        },
        run: (operation) => operation(),
      },
    });
    const line =
      "Connected to Beta. 2 Computers. Acme pays for models. Applies from your next turn.";
    assert.deepEqual(notices, [line]);
    assert.deepEqual(area.service.signals, [signal]);

    // What the window shows: its command host toasts information, and is
    // silent about an ordinary success.
    const interactions = createParakeetInteractions();
    const toasts: string[] = [];
    interactions.subscribeToasts((toast) => toasts.push(toast.message));
    const sessions: ReturnType<WhistlePresenter>[] = [];
    interactions.attach((present) => {
      sessions.push(present({ commandId: command.id, title: command.title }));
      return () => {
        sessions.length = 0;
      };
    });
    const [session] = sessions;
    assert.ok(session);
    await command.handler({
      origin: "keyboard",
      interaction: {
        signal,
        // SAFETY: The command asks only the one choice question.
        prompt: (() => Promise.resolve(beta.teamId)) as NonNullable<
          Parameters<typeof command.handler>[0]["interaction"]
        >["prompt"],
        notify: (notice) => {
          session.interaction.notify(notice);
        },
        run: (operation) => operation(),
      },
    });
    session.settle({ status: "handled" });
    assert.deepEqual(toasts, [line]);
  } finally {
    await area.cleanup();
  }
});
