import { localServiceReady } from "./fixtures/local-service-status.js";
import { LocalApiKeyRefusal } from "@fungi.computer/truffle/auth";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { expect, test, beforeEach, afterEach, spyOn } from "bun:test";
import { z } from "zod";
import { openPrivateModels } from "@fungi.computer/truffle";
import type { LocalAuthCliOptions } from "@fungi.computer/truffle/auth";
import { createPrivateLocalServiceManager } from "@fungi.computer/truffle/service";
import { localExtensions } from "@fungi.computer/truffle/extensions";
import { manageLocalExecRules } from "@fungi.computer/truffle/rules";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";
import { ShiitakeError } from "@fungi.computer/session-wire";
import { fungiCliFailureLine, runFungiCli } from "../src/cli.js";

const display = process.env.DISPLAY;
const ssh = process.env.SSH_CONNECTION;
beforeEach(() => {
  process.env.DISPLAY = ":fixture";
  delete process.env.SSH_CONNECTION;
});
afterEach(() => {
  if (display === undefined) delete process.env.DISPLAY;
  else process.env.DISPLAY = display;
  if (ssh === undefined) delete process.env.SSH_CONNECTION;
  else process.env.SSH_CONNECTION = ssh;
});

const cliVersion = z
  .looseObject({ version: z.string().min(1) })
  .parse(createRequire(import.meta.url)("../package.json")).version;

/** Pi's real OpenAI provider, opened once for the models these tests inject. */
const openaiProviders = (await openPrivateModels())
  .getProviders()
  .filter((provider) => provider.id === "openai");

test("version skips home work; refused activations and installed names warn once at distinct paths", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-cli-upgrade-"));
  const project = join(home, "project");
  const installed = join(home, ".fungi", "extensions", "installed.json");
  const activations = join(home, ".fungi", "extensions", "activations.json");
  const archive = join(home, ".fungi", "archive", "unversioned", "extensions");
  const archivedInstalled = join(archive, "installed.json");
  const archivedActivations = join(archive, "activations.json");
  const marker = join(home, ".fungi", "version.json");
  const source =
    "git+https://x-access-token:NOTICE_TEST_TOKEN@example.test/tool";
  let output = "";
  let errors = "";
  const originalStderr = process.stderr.write.bind(process.stderr);
  try {
    await mkdir(join(home, ".fungi", "extensions"), { recursive: true });
    await mkdir(project);
    // Synthetic reader-refused pair: the genuine npm 0.2.1 registry is compatible.
    const oldInstalled = JSON.stringify({
      extensions: {
        old: { current: "a", revisions: { a: { source } } },
      },
    });
    const oldActivations = JSON.stringify({
      projects: {},
      agents: { old: { x: { revision: "v1", capabilities: [] } } },
    });
    await writeFile(installed, oldInstalled);
    await writeFile(activations, oldActivations);
    process.stderr.write = (chunk: string | Uint8Array) => {
      errors += String(chunk);
      return true;
    };
    const io = {
      stdout: {
        write(chunk: string | Uint8Array) {
          output += String(chunk);
          return true;
        },
      },
      stderr: {
        write(chunk: string | Uint8Array) {
          errors += String(chunk);
          return true;
        },
      },
    };
    await runFungiCli(["--version"], io, {}, home);
    expect(output).toBe(`fungi ${cliVersion}\n`);
    expect(errors).toBe("");
    expect((await stat(installed)).isFile()).toBe(true);
    await assert.rejects(stat(marker), { code: "ENOENT" });

    const overrides = {
      createServiceManager: () => ({
        ...createPrivateLocalServiceManager({ home }),
        async discover() {
          // Exercise the real registry reader at the foreground CLI seam.
          await localExtensions({ home }).project(project);
          return { agents: [], sessions: [], problems: [] };
        },
      }),
    };
    await runFungiCli(["sessions", "list", "-C", project], io, overrides, home);
    expect(output).toContain("No saved conversations in");
    expect(errors).toContain("Upgraded an earlier Fungi →");
    expect(
      errors
        .split("\n")
        .filter((line) => line.includes("Extension activations:")),
    ).toEqual([`  Extension activations: ${archivedActivations}`]);
    expect(
      errors
        .split("\n")
        .filter((line) =>
          line.startsWith("Extensions from an earlier version"),
        ),
    ).toEqual([
      "Extensions from an earlier version were set aside: old. Re-add each with: fungi extension add <its source>. Archived registry: ~/.fungi/archive/unversioned/extensions/installed.json.",
    ]);
    expect(errors).not.toContain(source);
    expect(await readFile(archivedInstalled, "utf8")).toBe(oldInstalled);
    expect(await readFile(archivedActivations, "utf8")).toBe(oldActivations);
    const shippedNews = z
      .strictObject({ release: z.string(), lines: z.array(z.string()) })
      .parse(
        JSON.parse(
          await readFile(
            join(import.meta.dir, "../dist/whats-new.json"),
            "utf8",
          ),
        ),
      );
    expect(errors.includes("What's new:")).toBe(shippedNews.lines.length > 0);
    for (const line of shippedNews.lines)
      expect(errors).toContain("  • " + line);
    expect(JSON.parse(await readFile(marker, "utf8"))).toMatchObject({
      version: 1,
      release: shippedNews.release,
    });
    errors = "";
    await runFungiCli(["sessions", "list", "-C", project], io, overrides, home);
    expect(errors).toBe("");
  } finally {
    process.stderr.write = originalStderr;
    await rm(home, { recursive: true, force: true });
  }
});

test("a corrupt home store and truncated activations do not block sessions dispatch", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-corrupt-cli-home-"));
  const project = join(home, "project");
  const database = join(home, ".fungi", "agents", "broken", "agent.sqlite");
  const activations = join(home, ".fungi", "extensions", "activations.json");
  const archived = join(
    home,
    ".fungi",
    "archive",
    "unversioned",
    "extensions",
    "activations.json",
  );
  let output = "";
  let errors = "";
  try {
    await mkdir(project);
    await mkdir(join(home, ".fungi", "agents", "broken"), { recursive: true });
    await mkdir(join(home, ".fungi", "extensions"), { recursive: true });
    await writeFile(database, "not a database");
    await writeFile(activations, "{ truncated");
    await runFungiCli(
      ["sessions", "list", "-C", project],
      {
        stdout: { write: (chunk) => ((output += String(chunk)), true) },
        stderr: { write: (chunk) => ((errors += String(chunk)), true) },
      },
      {
        createServiceManager: () => ({
          ...createPrivateLocalServiceManager({ home }),
          discover() {
            return Promise.resolve({ agents: [], sessions: [], problems: [] });
          },
        }),
      },
      home,
    );
    expect(output).toContain("No saved conversations in");
    expect(errors).toContain(`Extension activations: ${archived}`);
    expect(errors).not.toContain("file is not a database");
    expect(await readFile(database, "utf8")).toBe("not a database");
    expect(await readFile(archived, "utf8")).toBe("{ truncated");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("CLI proof environment isolates HOME, XDG runtime, and provider credentials", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    expect(isolated.env.HOME).toBe(isolated.home);
    expect(isolated.env.HOME).not.toBe(process.env.HOME);
    for (const [key, path] of [
      ["XDG_CONFIG_HOME", join(isolated.home, ".config")],
      ["XDG_CACHE_HOME", join(isolated.home, ".cache")],
      ["XDG_DATA_HOME", join(isolated.home, ".local", "share")],
      ["XDG_STATE_HOME", join(isolated.home, ".local", "state")],
    ] as const)
      expect(isolated.env[key]).toBe(path);
    expect(isolated.env.XDG_RUNTIME_DIR).toBe(isolated.runtime);
    expect((await stat(isolated.runtime)).mode & 0o777).toBe(0o700);
    expect(
      isolated.environment({ OPENAI_API_KEY: "isolation-test" }),
    ).not.toHaveProperty("OPENAI_API_KEY");
  } finally {
    await isolated.cleanup();
  }
});

test("permissions list uses project grammar without mounting the Agent UI", async () => {
  const project = await mkdtemp(join(tmpdir(), "fungi-permissions-cli-"));
  try {
    let output = "";
    await runFungiCli(
      ["permissions", "list", "-C", project],
      {
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
      },
      {
        createRenderer: () => Promise.reject(new Error("unexpected renderer")),
      },
    );
    expect(output).toBe("");
    await assert.rejects(
      runFungiCli(["permissions", "unknown", "-C", project]),
      /Usage: fungi permissions/u,
    );
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("permissions list needs no Agent even when a project has multiple Agents", async () => {
  const project = await mkdtemp(join(tmpdir(), "fungi-permissions-cli-"));
  try {
    for (const name of ["alpha", "beta"])
      await mkdir(join(project, ".fungi", "agents", name), {
        recursive: true,
      });
    await runFungiCli(["permissions", "list", "-C", project]);
    await assert.rejects(
      runFungiCli(["permissions", "list", "alpha", "-C", project]),
      /Usage: fungi permissions/u,
    );
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("permissions from an Agent subfolder list and remove the project rule without creating a local store", async () => {
  const project = await mkdtemp(join(tmpdir(), "fungi-permissions-subfolder-"));
  const subfolder = join(project, "agent");
  try {
    await mkdir(subfolder);
    // Fungi ran at the project root before.
    await mkdir(join(project, ".fungi"));
    manageLocalExecRules(project, homedir(), "list");
    // A human approval has already stored the rule at the project root.
    const { localExecRules } = await import("@fungi.computer/truffle/rules");
    localExecRules(project, homedir()).add(["pnpm", "install"]);
    let output = "";
    await runFungiCli(["permissions", "list", "-C", subfolder], {
      stdout: { write: (text) => ((output += String(text)), true) },
    });
    expect(output).toContain('["pnpm","install"]');
    await runFungiCli([
      "permissions",
      "remove",
      '["pnpm","install"]',
      "-C",
      subfolder,
    ]);
    expect(manageLocalExecRules(project, homedir(), "list")).toEqual([]);
    await assert.rejects(
      import("node:fs/promises").then(({ stat }) =>
        stat(join(subfolder, ".fungi")),
      ),
      { code: "ENOENT" },
    );
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("--yes is accepted for the bare CLI and never mounts an unattended agent UI", async () => {
  let output = "";
  const models: NonNullable<LocalAuthCliOptions["models"]> = {
    getAuth: () => Promise.resolve(undefined),
    getProviders: () => openaiProviders,
    checkAuth: () => Promise.resolve({ type: "oauth" }),
    login: () => Promise.reject(new Error("unexpected login")),
    logout: () => Promise.resolve(),
  };
  await runFungiCli(
    ["--yes"],
    {
      authModels: models,
      interactive: false,
      stdout: {
        write(chunk) {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      createRenderer: () => Promise.reject(new Error("unexpected renderer")),
    },
  );
  expect(output).toContain("Use fungi run <prompt> for automation");
});

test("help describes the actual entry modes without opening a Session", async () => {
  for (const flag of ["--help", "-h"]) {
    let output = "";
    await runFungiCli([flag], {
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    });
    expect(output).toContain("fungi run [prompt]");
    // Internal and developer entry points stay out of public help.
    expect(output).not.toContain("serve");
    expect(output).not.toContain("git-credential");
    expect(output).not.toContain("from-source");
    expect(output).toContain("fungi update                   Update fungi");
    expect(output).toContain("fungi stop");
    expect(output).toContain("fungi login");
    expect(output).toContain("fungi status");
    expect(output).toContain("fungi logout");
    expect(output).not.toContain("--connect");
    expect(output).not.toContain("--model");
    expect(output).not.toContain("--reasoning");
    expect(output).toContain("/model and /thinking");
  }
});

test("login help explains the SSH copy-code path for any subscription", async () => {
  let output = "";
  await runFungiCli(["login", "--help"], {
    stdout: {
      write: (chunk) => {
        output += String(chunk);
        return true;
      },
    },
  });
  expect(output).toContain("fungi login --provider <id> --auth-type oauth");
  expect(output).toContain("over SSH");
  expect(output).toContain(
    "paste the authorization code or the final\nredirect URL",
  );
});

test("top-level auth commands use the injected Local owner before renderer creation", async () => {
  const calls: {
    action: string;
    method: string | undefined;
    output: string;
  }[] = [];
  const renderer = () => {
    throw new Error("auth commands must not create a renderer");
  };
  for (const [action, method] of [
    ["login", "device-code"],
    ["status", undefined],
    ["logout", undefined],
  ] as const) {
    await runFungiCli(
      method === undefined ? [action] : [action, "--method", method],
      {},
      {
        createRenderer: () => Promise.resolve(renderer()),
        runAuth: (received, options) =>
          Promise.resolve().then(() => {
            calls.push({
              action: received,
              method: options?.method,
              output: "",
            });
          }),
      },
    );
  }
  expect(calls.map(({ action, method }) => [action, method])).toEqual([
    ["login", "device-code"],
    ["status", undefined],
    ["logout", undefined],
  ]);
});

test("default top-level auth dispatch uses the maintained Models owner", async () => {
  let selectedMethod: string | undefined;
  let statusOutput = "";
  const authModels: NonNullable<LocalAuthCliOptions["models"]> = {
    getAuth: () => Promise.resolve(undefined),
    getProviders: () => openaiProviders,
    checkAuth: () => Promise.resolve({ type: "oauth" }),
    login: async (_provider, _method, interaction) => {
      selectedMethod = await interaction.prompt({
        type: "select",
        message: "method",
        options: [{ id: "device_code", label: "device" }],
      });
      return { type: "oauth", access: "", refresh: "", expires: 0 };
    },
    logout: () => Promise.resolve(),
  };
  const output = {
    write: (chunk: string) => {
      statusOutput += chunk;
      return true;
    },
  };
  const createRenderer = () =>
    Promise.reject(
      new Error("top-level auth must run before renderer creation"),
    );
  await runFungiCli(
    ["status"],
    { authModels, stdout: output },
    { createRenderer },
  );
  await runFungiCli(
    [
      "login",
      "--provider",
      "openai",
      "--auth-type",
      "oauth",
      "--method",
      "device-code",
    ],
    { authModels, stdout: output },
    { createRenderer },
  );
  expect(statusOutput).toContain("signed in (subscription)");
  expect(selectedMethod).toBe("device_code");
});

test("--method is rejected before unrelated command dispatch", async () => {
  let authCalls = 0;
  await assert.rejects(
    runFungiCli(
      ["resume", "--method", "browser"],
      {},
      {
        runAuth: () => {
          authCalls += 1;
          return Promise.resolve();
        },
        createRenderer: () =>
          Promise.reject(new Error("renderer must not be reached")),
      },
    ),
    /--method is only valid with fungi login/u,
  );
  expect(authCalls).toBe(0);
});

test("invalid commands and unknown flags are rejected before dispatch", async () => {
  await assert.rejects(
    runFungiCli(["not-a-command"]),
    /Unknown fungi command/u,
  );
  await assert.rejects(runFungiCli(["--not-an-option"]));
  await assert.rejects(
    runFungiCli(["run", "one", "two"]),
    /at most one prompt/u,
  );
});

test("sessions grammar requires a listed number or --last and rejects unrelated options", async () => {
  for (const args of [
    ["sessions", "resume"],
    ["sessions", "resume", "0"],
    ["sessions", "resume", "1", "--last"],
    ["sessions", "list", "--last"],
    ["sessions", "list", "--model", "fixture"],
    ["sessions", "show"],
    ["sessions", "status", "one", "--last"],
    ["sessions", "status", "one", "--errors"],
    ["sessions", "watch", "one", "--last"],
    ["sessions", "show", "one", "--errors", "--json", "--provider", "other"],
  ])
    await assert.rejects(
      runFungiCli(args),
      /Usage: fungi sessions|Session number|accepts only/u,
    );
  let help = "";
  await runFungiCli(["sessions", "--help"], {
    stdout: {
      write: (chunk) => {
        help += String(chunk);
        return true;
      },
    },
  });
  assert.match(help, /sessions resume <number\|session-id\|prefix>/u);
});

test("stop awaits the service owner without opening a renderer or restarting it", async () => {
  const stopping = Promise.withResolvers<{
    kind: "stopped";
    endedCommands: number;
  }>();
  const entered = Promise.withResolvers<undefined>();
  let output = "";
  const running = runFungiCli(
    ["stop"],
    {
      stdout: {
        write(chunk) {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      createRenderer: () => {
        throw new Error("must not mount");
      },
      createServiceManager: () => ({
        ...createPrivateLocalServiceManager(),
        start: () => {
          throw new Error("must not start");
        },
        stop: () => {
          entered.resolve(undefined);
          return stopping.promise;
        },
      }),
    },
  );
  await entered.promise;
  expect(output).toBe("");
  stopping.resolve({ kind: "stopped", endedCommands: 0 });
  await running;
  expect(output).toContain("Local service stopped");
});

test.each([true, false])(
  "stop reports an absent service in one clean line (record cleaned: %s)",
  async (recordCleaned) => {
    let output = "";
    await runFungiCli(
      ["stop"],
      {
        interactive: false,
        stdout: {
          write(chunk) {
            output += String(chunk);
            return true;
          },
        },
      },
      {
        createServiceManager: () => ({
          ...createPrivateLocalServiceManager(),
          stop: () => Promise.resolve({ kind: "not-running", recordCleaned }),
        }),
      },
    );
    expect(output).toBe(
      recordCleaned
        ? "Local service wasn't running; cleaned up its record. Saved Sessions preserved.\n"
        : "Local service wasn't running. Saved Sessions preserved.\n",
    );
  },
);

test("stop says in one line that a service which ignored SIGTERM was killed", async () => {
  let output = "";
  await runFungiCli(
    ["stop"],
    {
      interactive: false,
      stdout: {
        write(chunk) {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      createServiceManager: () => ({
        ...createPrivateLocalServiceManager(),
        stop: () => Promise.resolve({ kind: "killed", endedCommands: 2 }),
      }),
    },
  );
  expect(output).toBe(
    "Local service did not stop within 5 seconds, so it was killed. Saved Sessions preserved; interrupted turns resume when the service next starts. Ended 2 leftover commands the service had started.\n",
  );
});

test("stop propagates shutdown failure and rejects selection arguments", async () => {
  const failure = new Error("owner drain failed");
  await assert.rejects(
    runFungiCli(
      ["stop"],
      {},
      {
        createServiceManager: () => ({
          ...createPrivateLocalServiceManager(),
          stop: () => Promise.reject(failure),
        }),
      },
    ),
    (cause) => cause === failure,
  );
  for (const args of [
    ["stop", "other"],
    ["stop", "--db", "other"],
    ["stop", "--provider", "other"],
  ]) {
    await assert.rejects(
      runFungiCli(args),
      /does not accept arguments or options/,
    );
  }
});

test("hosted capability selection uses an endpoint and a local Session", async () => {
  for (const args of [["run", "--fungi-mcp-credential", "./credential"]])
    await assert.rejects(runFungiCli(args), /Unknown option/u);
  for (const args of [
    ["run", "--connect", "http://127.0.0.1:43123"],
    ["stop"],
    ["serve"],
  ])
    await assert.rejects(
      runFungiCli([...args, "--fungi-mcp", "https://hub.test/mcp"]),
      /only valid for a local Session, fungi login, fungi logout or fungi computer/u,
    );
});

test("fungi login sends the selected MCP endpoint to the OAuth enrollment flow", async () => {
  let selected: string | undefined;
  let output = "";
  await runFungiCli(
    ["login", "--fungi-mcp", "https://hub.test/api/teams/team-1/mcp"],
    {
      stdout: {
        write(chunk: string | Uint8Array) {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      browserAvailable: () => true,
      signInFungi: (endpoint) => {
        selected = endpoint;
        return Promise.resolve();
      },
    },
  );
  expect(selected).toBe("https://hub.test/api/teams/team-1/mcp");
  expect(output).toContain("Fungi login complete");
});

test("fungi computer attach accepts the notice, attaches the folder and runs until stopped", async () => {
  let output = "";
  const calls: unknown[] = [];
  await runFungiCli(
    [
      "computer",
      "attach",
      "cedar",
      "project",
      "--fungi-mcp",
      "https://hub.test/api/teams/team-1/mcp",
      "--host-label",
      "Levi machine",
      "--yes",
    ],
    {
      cwd: "/work",
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      computerOwners: {
        attach: (endpoint, input) => {
          calls.push(["attach", endpoint, input]);
          return Promise.resolve({
            kind: "attached",
            computerId: "computer_one",
            computerName: "cedar",
            backendId: "local-abcdefghijklmnop",
            rootPath: "/work/project",
          });
        },
        run: (endpoint, computer, options) => {
          calls.push(["run", endpoint, computer]);
          options.onStatus?.({ kind: "online" });
          options.onStatus?.({
            kind: "kept",
            names: ["notes (folder version 2026-12-24).md", "odd\u001b[2J"],
          });
          return Promise.resolve("stopped");
        },
      },
    },
  );
  expect(calls).toEqual([
    [
      "attach",
      "https://hub.test/api/teams/team-1/mcp",
      {
        computer: "cedar",
        folderPath: "/work/project",
        hostLabel: "Levi machine",
      },
    ],
    ["run", "https://hub.test/api/teams/team-1/mcp", "computer_one"],
  ]);
  expect(output).toContain("as you, starting in this folder");
  expect(output).toContain("The Computer wins");
  expect(output).toContain("cedar: online");
  expect(output).toContain(
    'Your version is kept as:\n  "notes (folder version 2026-12-24).md"\n  "odd\\u001b[2J"\n',
  );
  expect(output).toContain("re-run attach to reconnect");
});

test("fungi computer attach refuses to run unattended without --yes", async () => {
  let attached = false;
  await assert.rejects(
    runFungiCli(
      [
        "computer",
        "attach",
        "cedar",
        "/work/project",
        "--fungi-mcp",
        "https://hub.test/api/teams/team-1/mcp",
      ],
      { interactive: false, stdout: { write: () => true } },
      {
        computerOwners: {
          attach: () => {
            attached = true;
            return Promise.resolve({ kind: "not-found" });
          },
        },
      },
    ),
    /--yes/u,
  );
  expect(attached).toBe(false);
});

test("fungi computer detach delegates to the Local attachment owner", async () => {
  let output = "";
  const calls: unknown[] = [];
  await runFungiCli(
    [
      "computer",
      "detach",
      "cedar",
      "--fungi-mcp",
      "https://hub.test/api/teams/team-1/mcp",
    ],
    {
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      computerOwners: {
        detach: (endpoint, computer) => {
          calls.push([String(endpoint), computer]);
          return Promise.resolve({ kind: "detached" });
        },
      },
    },
  );
  expect(calls).toEqual([["https://hub.test/api/teams/team-1/mcp", "cedar"]]);
  expect(output).toContain("Detached this machine from cedar");
});

test("fungi logout prints Local's shared outcome including unconfirmed Computers", async () => {
  const sink = capture();
  const message =
    "Signed out here. Computer cedar may still be attached. Visit https://hub.test/teams/team-1/computers";
  await runFungiCli(
    ["logout", "--fungi-mcp", "https://hub.test/api/teams/team-1/mcp"],
    { stdout: sink.stdout },
    {
      signOutFungi: () =>
        Promise.resolve({
          kind: "revoked",
          message,
          unconfirmedComputers: [
            { name: "cedar", url: "https://hub.test/teams/team-1/computers" },
          ],
        }),
    },
  );
  expect(sink.text()).toBe(`${message}\n`);
});

test("one-shot CLI saves the endpoint for Local before connecting", async () => {
  const isolated = await createIsolatedCliEnvironment();
  const project = join(isolated.home, "project");
  await mkdir(project);
  try {
    const stopped = new Error("selection observed");
    let selected:
      | Parameters<
          ReturnType<typeof createPrivateLocalServiceManager>["connect"]
        >[0]
      | undefined;
    await assert.rejects(
      runFungiCli(
        [
          "run",
          "hello",
          "--fungi-mcp",
          "https://hub.test/api/teams/selected/mcp",
          "--cd",
          "project",
        ],
        { cwd: isolated.home },
        {
          createServiceManager: () => ({
            ...createPrivateLocalServiceManager(),
            connect: (selection) => {
              selected = selection;
              return Promise.reject(stopped);
            },
          }),
        },
      ),
      (cause) => cause === stopped,
    );
    expect(selected).toMatchObject({ invocationRoot: project });
    expect(selected).not.toHaveProperty("fungiMcp");
    expect(
      await readFile(join(project, ".fungi", "team-mcp.json"), "utf8"),
    ).toContain("https://hub.test/api/teams/selected/mcp");
  } finally {
    await isolated.cleanup();
  }
});

test.each([
  { flag: undefined, expected: undefined },
  { flag: "--yolo", expected: "full-access" },
  { flag: "--full-access", expected: "full-access" },
  { flag: "--workspace", expected: "workspace" },
  { flag: "--read-only", expected: "read-only" },
])(
  "one-shot forwards the person's mode ($flag)",
  async ({ flag, expected }) => {
    const root = await mkdtemp(join(tmpdir(), "fungi-cli-sandbox-"));
    const home = join(root, "home");
    const project = join(root, "project");
    await mkdir(home);
    await mkdir(project);
    const stopped = new Error("selection observed before any work");
    let selected = false;
    let selectedMode: string | undefined;
    try {
      await assert.rejects(
        runFungiCli(
          [
            "run",
            "proof",
            "--fungi-mcp",
            "https://hub.test/api/teams/selected/mcp",
            ...(flag === undefined ? [] : [flag]),
          ],
          { cwd: project },
          {
            createServiceManager: () => ({
              ...createPrivateLocalServiceManager({ home }),
              connect: (selection) => {
                selected = true;
                selectedMode = selection.mode;
                return Promise.reject(stopped);
              },
            }),
          },
          home,
        ),
        (cause) => cause === stopped,
      );
      expect(selected).toBe(true);
      expect(selectedMode).toBe(expected);
    } finally {
      await rm(root, { recursive: true });
    }
  },
);

test("mode CLI rejects conflicting switches, unrelated commands and superseded modes before selection", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-cli-sandbox-grammar-"));
  try {
    for (const argv of [
      ["run", "proof", "--yolo", "--workspace"],
      ["run", "proof", "--read-only", "--full-access"],
      ["status", "--yolo"],
      ["--safe"],
      ["--require-sandbox"],
      ["--mode", "safe"],
    ])
      await assert.rejects(
        runFungiCli(
          argv,
          {},
          {
            createServiceManager: () => {
              throw new Error("must reject before Local selection");
            },
          },
          home,
        ),
        /Choose only one|only valid|Unknown option/,
      );
  } finally {
    await rm(home, { recursive: true });
  }
});

function capture() {
  let output = "";
  return {
    stdout: {
      write(chunk: string | Uint8Array) {
        output += String(chunk);
        return true;
      },
    },
    text: () => output,
  };
}

const packageVersion = z
  .looseObject({ version: z.string().min(1) })
  .parse(createRequire(import.meta.url)("../package.json")).version;

test("--version and -V print the package version", async () => {
  for (const flag of ["--version", "-V"]) {
    const sink = capture();
    await runFungiCli([flag], { stdout: sink.stdout });
    expect(sink.text()).toBe(`fungi ${packageVersion}\n`);
  }
});

test("per-command help works through --help and fungi help", async () => {
  for (const args of [
    ["login", "--help"],
    ["help", "login"],
  ]) {
    const sink = capture();
    await runFungiCli(args, { stdout: sink.stdout });
    expect(sink.text()).toMatch(/--fungi-mcp <url>\s+Advanced/u);
    expect(sink.text()).toContain(
      "Signing in to Fungi opens your browser once",
    );
  }
  const global = capture();
  await runFungiCli(["help"], { stdout: global.stdout });
  expect(global.text()).toContain("Start here:");
  expect(global.text()).toContain("-V, --version");
  const logout = capture();
  await runFungiCli(["logout", "-h"], { stdout: logout.stdout });
  expect(logout.text()).toContain("fungi logout --fungi-mcp <url>");
  await assert.rejects(
    runFungiCli(["help", "nope"]),
    /Unknown fungi command: nope/u,
  );
});

test("fungi logout --fungi-mcp removes the Fungi MCP login for that origin", async () => {
  const selected: string[] = [];
  const sink = capture();
  await runFungiCli(
    ["logout", "--fungi-mcp", "https://hub.test/api/teams/team-1/mcp"],
    { stdout: sink.stdout },
    {
      signOutFungi: (endpoint) => {
        if (endpoint === undefined)
          throw new Error("Expected the explicit MCP endpoint");
        selected.push(endpoint);
        return Promise.resolve({
          kind: "removed",
          message:
            "Signed out here. Couldn't confirm with Fungi; you can revoke this login under Connected logins.",
          unconfirmedComputers: [],
        });
      },
      runAuth: () => Promise.reject(new Error("provider logout must not run")),
    },
  );
  expect(selected).toEqual(["https://hub.test/api/teams/team-1/mcp"]);
  expect(sink.text()).toBe(
    "Signed out here. Couldn't confirm with Fungi; you can revoke this login under Connected logins.\n",
  );
  await assert.rejects(
    runFungiCli([
      "logout",
      "--fungi-mcp",
      "https://hub.test",
      "--provider",
      "openai",
    ]),
    /cannot be combined with provider login options/u,
  );
});

test("fungi status includes the saved Fungi MCP login", async () => {
  for (const [login, expected] of [
    [
      { issuer: "https://hub.test", accessExpiresAt: new Date(0) },
      "Fungi account: hub.test · no Team chosen",
    ],
    [undefined, "Fungi account: not signed in. Run fungi login."],
  ] as const) {
    const sink = capture();
    await runFungiCli(
      ["status"],
      { stdout: sink.stdout },
      {
        runAuth: () => Promise.resolve(),
        readFungiStatus: () => Promise.resolve(login),
      },
    );
    expect(sink.text()).toContain(expected);
  }
});

test("an interactive Fungi MCP login confirms before replacing another origin", async () => {
  const { Readable } = await import("node:stream");
  const sink = capture();
  let answer: boolean | undefined;
  await runFungiCli(
    ["login", "--fungi-mcp", "https://hub.test/api/teams/team-1/mcp"],
    {
      stdout: sink.stdout,
      stdin: Readable.from(["y\n"]),
      interactive: true,
      authOnly: true,
    },
    {
      browserAvailable: () => true,
      signInFungi: async (_endpoint, options) => {
        answer = await options.confirmReplace?.(
          "https://preview.test",
          "https://hub.test",
        );
      },
    },
  );
  expect(answer).toBe(true);
  expect(sink.text()).toContain("Fungi is logged in to https://preview.test.");
  expect(sink.text()).toContain("https://hub.test?");
  let offered = true;
  await runFungiCli(
    ["login", "--fungi-mcp", "https://hub.test/api/teams/team-1/mcp"],
    { stdout: capture().stdout, interactive: false },
    {
      browserAvailable: () => true,
      signInFungi: (_endpoint, options) => {
        offered = options.confirmReplace !== undefined;
        return Promise.resolve();
      },
    },
  );
  expect(offered).toBe(false);
});

test("a service failure without a model login preserves its real cause without extra guidance", async () => {
  const stopped = new Error("model stream failed");
  const written: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  };
  try {
    await assert.rejects(
      runFungiCli(
        ["run", "hello"],
        {
          cwd: "/tmp",
          authModels: {
            getAuth: () => Promise.resolve(undefined),
            getProviders: () => openaiProviders,
            checkAuth: () => Promise.resolve(undefined),
            login: () => Promise.reject(new Error("unused")),
            logout: () => Promise.resolve(),
          },
        },
        {
          createServiceManager: () => ({
            ...createPrivateLocalServiceManager(),
            connect: () => Promise.reject(stopped),
          }),
        },
      ),
      (cause) => cause === stopped,
    );
  } finally {
    process.stderr.write = original;
  }
  expect(written.join("")).toBe("");
});

test("fungi computers lists Team state and start uses lantern progress without opening a Session", async () => {
  let output = "";
  const endpoint = "https://hub.test/api/teams/team-1/mcp";
  const io = {
    interactive: false,
    stdout: {
      write: (chunk: string | Uint8Array) => {
        output += String(chunk);
        return true;
      },
    },
  };
  const owners = {
    list: () =>
      Promise.resolve([
        { computerId: "a", name: "cedar", state: "running" as const },
        { computerId: "b", name: "birch", state: "sleeping" as const },
        { computerId: "c", name: "elm", state: "queued" as const, position: 3 },
        { computerId: "d", name: "oak", state: "starting" as const },
      ]),
  };
  await runFungiCli(["computers", "--fungi-mcp", endpoint], io, {
    computersOwners: { list: owners.list },
  });
  expect(output).toContain("cedar (a): running");
  expect(output).toContain("birch (b): sleeping");
  expect(output).toContain("elm (c): queued #3");
  expect(output).toContain("oak (d): starting");
  output = "";
  await runFungiCli(
    ["computers", "start", "cedar", "--fungi-mcp", endpoint],
    io,
    {
      computersOwners: {
        start: (url, name, options) => {
          expect(url).toBe(endpoint);
          expect(name).toBe("cedar");
          options.onState({ state: "queued", position: 2 });
          options.onState({ state: "queued", position: 1 });
          options.onState({ state: "running" });
          return Promise.resolve({ computerId: "a", name: "cedar" });
        },
      },
    },
  );
  expect(output).toContain("cedar: queued #2");
  expect(output).toContain("cedar: queued #1");
  expect(output).toContain("cedar: running");
});

test("fungi computers rejects malformed command grammar", async () => {
  for (const argv of [
    ["computers", "start"],
    ["computers", "stop", "cedar"],
    ["computers", "extra"],
  ])
    await assert.rejects(runFungiCli(argv), /Usage: fungi computers/u);
});

test("fungi computers stops its wait on Ctrl-C and removes signal listeners", async () => {
  let output = "";
  const listeners = new Map<string, () => void>();
  await runFungiCli(
    [
      "computers",
      "start",
      "cedar",
      "--fungi-mcp",
      "https://hub.test/api/teams/team-1/mcp",
    ],
    {
      interactive: false,
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
      signals: {
        on: (signal, listener) => {
          listeners.set(signal, listener);
        },
        off: (signal) => {
          listeners.delete(signal);
        },
      },
    },
    {
      computersOwners: {
        start: (_url, _name, options) => {
          listeners.get("SIGINT")?.();
          options.signal?.throwIfAborted();
          return Promise.reject(new Error("unreachable"));
        },
      },
    },
  );
  expect(listeners.size).toBe(0);
  expect(output).toContain("Stopped waiting");
  expect(output).not.toContain("cedar: running");
});

test("Fungi login accepts an explicit Hub and enrolls one account for models and MCP", async () => {
  const sink = capture();
  let selected: string | undefined;
  await runFungiCli(
    ["login", "--provider", "fungi", "--hub", "https://staging.fungi.computer"],
    { interactive: false, stdout: sink.stdout },
    {
      browserAvailable: () => true,
      signInFungi: (issuer) => {
        selected = issuer;
        return Promise.resolve();
      },
    },
  );
  expect(selected).toBe("https://staging.fungi.computer/");
  expect(sink.text()).toContain("Fungi login complete");
});

test("bare login keeps the saved Hub and models payer under the shared Fungi account", async () => {
  let selected: string | undefined;
  const sink = capture();
  await runFungiCli(
    ["login"],
    { interactive: false, stdout: sink.stdout },
    {
      readFungiStatus: () =>
        Promise.resolve({
          issuer: "https://saved.test",
          accessExpiresAt: new Date(0),
        }),
      browserAvailable: () => true,
      signInFungi: (issuer) => {
        selected = issuer;
        return Promise.resolve();
      },
      runAuth: () =>
        Promise.reject(new Error("must not fall back to another provider")),
    },
  );
  expect(selected).toBe("https://saved.test/");
});

test("Hub selection rejects foreign provider options and invalid origins before sign-in", async () => {
  let calls = 0;
  for (const argv of [
    ["login", "--provider", "anthropic", "--hub", "https://hub.test"],
    ["status", "--hub", "https://hub.test"],
    ["run", "hi", "--hub", "https://hub.test"],
    ["login", "--hub", "http://not-loopback.test"],
    ["login", "--hub", "https://hub.test/api/teams"],
    ["login", "--hub", "https://hub.test?secret=fixture"],
    ["login", "--hub", "https://user:fixture@hub.test"],
  ]) {
    await assert.rejects(
      runFungiCli(
        argv,
        { interactive: false },
        {
          browserAvailable: () => true,
          signInFungi: () => {
            calls += 1;
            return Promise.resolve();
          },
        },
      ),
    );
  }
  expect(calls).toBe(0);
});

test("Fungi status prints selected paying Team metadata without checking remote authority", async () => {
  const sink = capture();
  await runFungiCli(
    ["status", "--provider", "fungi"],
    { stdout: sink.stdout },
    {
      runAuth: () => Promise.resolve(),
      readFungiStatus: () =>
        Promise.resolve({
          issuer: "https://hub.test",
          accessExpiresAt: new Date(0),
          team: { teamId: "team-1", name: "Garden", handle: "garden" },
          teamCount: 2,
        }),
    },
  );
  expect(sink.text()).toContain("Garden (garden)");
  expect(sink.text()).not.toContain("team-1");
  expect(sink.text()).not.toContain("token");
});

test("Fungi CLI login obeys the subscription kill switch before opening account enrollment", async () => {
  const saved = process.env.FUNGI_SUBSCRIPTION_KILL;
  process.env.FUNGI_SUBSCRIPTION_KILL = "fungi";
  let calls = 0;
  try {
    await assert.rejects(
      runFungiCli(
        ["login", "--provider", "fungi"],
        { interactive: false },
        {
          browserAvailable: () => true,
          signInFungi: () => {
            calls += 1;
            return Promise.resolve();
          },
        },
      ),
      /Fungi models are paused/u,
    );
    expect(calls).toBe(0);
  } finally {
    if (saved === undefined) delete process.env.FUNGI_SUBSCRIPTION_KILL;
    else process.env.FUNGI_SUBSCRIPTION_KILL = saved;
  }
});

test("ACP dispatches the Local stdio owner before setup or terminal rendering", async () => {
  const isolated = await createIsolatedCliEnvironment();
  const project = join(isolated.home, "project");
  await mkdir(project);
  try {
    let root: string | undefined;
    let output = "";
    await runFungiCli(
      ["acp", "-C", "project"],
      {
        cwd: isolated.home,
        interactive: true,
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
      },
      {
        runAcp: (options) => {
          root = options.invocationRoot;
          return Promise.resolve();
        },
        createRenderer: () =>
          Promise.reject(new Error("ACP must not mount the TUI")),
      },
    );
    expect(root).toBe(project);
    expect(output).toBe("");
  } finally {
    await isolated.cleanup();
  }
});

test("ACP rejects unrelated options and extra arguments before opening its door", async () => {
  for (const args of [
    ["--model", "wrong"],
    ["--yes"],
    ["--connect", "http://example.com"],
    ["unexpected"],
  ]) {
    await assert.rejects(
      runFungiCli(
        ["acp", ...args],
        {},
        {
          runAcp: () => Promise.reject(new Error("ACP must not open")),
        },
      ),
      /not valid with fungi acp|Usage: fungi acp/u,
    );
  }
});

test("ACP terminal authentication's appended login uses the ordinary login owner", async () => {
  let endpoint: string | undefined;
  await runFungiCli(
    [
      "acp",
      "login",
      "--provider",
      "fungi",
      "--hub",
      "https://staging.fungi.computer",
    ],
    {},
    {
      browserAvailable: () => true,
      signInFungi: (received) => {
        endpoint = received;
        return Promise.resolve();
      },
      runAcp: () => Promise.reject(new Error("Login must not open ACP")),
    },
  );
  expect(endpoint).toBe("https://staging.fungi.computer/");
});

test("ACP help names stdio and the maintained login flow", async () => {
  let output = "";
  await runFungiCli(["acp", "--help"], {
    stdout: {
      write: (chunk) => {
        output += String(chunk);
        return true;
      },
    },
  });
  expect(output).toContain("stdin/stdout");
  expect(output).toContain("fungi acp login");
});

test("ACP login retains parsed options before the command, including a value named acp", async () => {
  let method: string | undefined;
  await runFungiCli(
    ["--method", "acp", "acp", "login", "--provider", "openai"],
    {},
    {
      runAuth: (_action, options) => {
        method = options?.method;
        return Promise.resolve();
      },
      runAcp: () => Promise.reject(new Error("Login must not open ACP")),
    },
  );
  expect(method).toBe("acp");
});

test("ACP login passes any provider and auth type through to the shared login", async () => {
  let call: [string, string | undefined, string | undefined] | undefined;
  await runFungiCli(
    ["acp", "login", "--provider", "fixture", "--auth-type", "oauth"],
    {},
    {
      runAuth: (action, options) => {
        call = [action, options?.providerId, options?.authType];
        return Promise.resolve();
      },
      runAcp: () => Promise.reject(new Error("Login must not open ACP")),
    },
  );
  expect(call).toEqual(["login", "fixture", "oauth"]);
});

test("fungi extension add reports a package's model logins; enable and disable logins change the user-wide activation", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-extension-logins-"));
  const activations = join(home, ".fungi", "extensions", "activations.json");
  const loginsOf = async () =>
    z
      .object({ logins: z.record(z.string(), z.string()).default({}) })
      .parse(JSON.parse(await readFile(activations, "utf8"))).logins;
  let output = "";
  const run = (...args: string[]) =>
    runFungiCli(
      ["extension", ...args],
      {
        cwd: home,
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
      },
      {},
      home,
    );
  try {
    await run(
      "add",
      join(
        import.meta.dir,
        "../../../runtimes/local/test/fixtures/login-extension",
      ),
    );
    expect(output).toContain(
      "Model logins (1): fixture subscription. Let it fill them with fungi extension enable logins login-fixture.",
    );
    await run("enable", "logins", "login-fixture");
    expect(Object.keys(await loginsOf())).toEqual(["login-fixture"]);
    expect(output).toContain("Enabled model logins for login-fixture");
    await run("disable", "logins", "login-fixture");
    expect(await loginsOf()).toEqual({});
    expect(output).toContain("Disabled model logins for login-fixture");
    await run("disable", "logins", "login-fixture");
    expect(output).toContain("login-fixture was not enabled for model logins.");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("ACP terminal login accepts the editor's configured project root without passing it to login", async () => {
  const isolated = await createIsolatedCliEnvironment();
  await mkdir(join(isolated.home, "acp"));
  try {
    for (const root of [["-C", "acp"], [`--cd=${isolated.home}`]]) {
      let loggedIn = false;
      await runFungiCli(
        ["acp", ...root, "login", "--provider", "openai"],
        {
          cwd: isolated.home,
          stdout: { write: () => true },
        },
        {
          runAuth: (action) => {
            loggedIn = action === "login";
            return Promise.resolve();
          },
          runAcp: () => Promise.reject(new Error("Login must not open ACP")),
        },
      );
      expect(loggedIn).toBe(true);
    }
  } finally {
    await isolated.cleanup();
  }
});

test("Git credential operations bypass banners and never echo supplied credentials", async () => {
  for (const action of ["store", "erase"]) {
    let output = "";
    await runFungiCli(
      [
        "git-credential",
        action,
        "--hub",
        "https://hub.test",
        "--team",
        "team-a",
      ],
      {
        interactive: true,
        stdin: Readable.from(["password=disposable-test-capability\n\n"]),
        stdout: {
          write(chunk) {
            output += String(chunk);
            return true;
          },
        },
      },
    );
    expect(output).toBe("");
  }
});

test("hidden commands still explain themselves when asked by name", async () => {
  let output = "";
  const stdout = {
    write: (chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    },
  };
  await runFungiCli(["git-credential", "--help"], { stdout });
  expect(output).toContain(
    "Usage: fungi git-credential remote|get|store|erase",
  );
  output = "";
  await runFungiCli(["update", "--help"], { stdout });
  expect(output).toContain("latest release of @fungi.computer/spore on npm");
  expect(output).not.toContain("integration");
});

for (const columns of [40, 80, 120])
  test(`resume with no saved conversations wraps a compact folder at ${String(columns)} columns`, async () => {
    const isolated = await createIsolatedCliEnvironment();
    const project = join(
      isolated.home,
      "a-very-long-ancestor-folder/release-readiness/scratchpad/fungi-empty-project",
    );
    await mkdir(project, { recursive: true });
    const { PassThrough } = await import("node:stream");
    const stdout = Object.assign(new PassThrough(), { columns });
    let output = "";
    stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    try {
      await runFungiCli(
        ["resume", "-C", project],
        { interactive: true, stdout },
        {
          createServiceManager: () => ({
            ...createPrivateLocalServiceManager(),
            discover: () =>
              Promise.resolve({ agents: [], sessions: [], problems: [] }),
          }),
          createRenderer: () =>
            Promise.reject(
              new Error("renderer must not open without Sessions"),
            ),
        },
      );
      expect(output).toContain("…/scratchpad/fungi-empty-project");
      expect(output).not.toContain("a-very-long-ancestor-folder");
      const lines = output.trimEnd().split("\n");
      expect(lines.every((line) => Bun.stringWidth(line) <= columns)).toBe(
        true,
      );
      expect(lines).toContain("Run fungi to start one.");
      expect(output.replace(/\s+/gu, " ").trim()).toBe(
        "No saved conversations in …/scratchpad/fungi-empty-project yet. Run fungi to start one.",
      );
    } finally {
      stdout.destroy();
      await isolated.cleanup();
    }
  });

test("fungi resume names an Agent folder that was deleted and offers a fresh start", async () => {
  const isolated = await createIsolatedCliEnvironment();
  const { PassThrough } = await import("node:stream");
  let output = "";
  const stdout = Object.assign(new PassThrough(), { columns: 80 });
  stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  try {
    await runFungiCli(
      ["resume", "-C", isolated.home],
      { interactive: true, stdout },
      {
        createServiceManager: () => ({
          ...createPrivateLocalServiceManager(),
          discover: () =>
            Promise.resolve({
              agents: [],
              sessions: [],
              problems: [{ kind: "folder_gone", folder: "deleted/sub" }],
            }),
        }),
        createRenderer: () =>
          Promise.reject(new Error("renderer must not open without Sessions")),
      },
    );
    expect(output).toContain("deleted/sub");
    expect(output.replace(/\s+/gu, " ")).toContain(
      "Run fungi new to start fresh",
    );
  } finally {
    stdout.destroy();
    await isolated.cleanup();
  }
});

test("fungi logout --provider fungi signs out through the shared Fungi account owner", async () => {
  let signedOut = false;
  let output = "";
  await runFungiCli(
    ["logout", "--provider", "fungi"],
    {
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      signOutFungi: () => {
        signedOut = true;
        return Promise.resolve({
          kind: "revoked",
          unconfirmedComputers: [],
          message: "Signed out of Fungi.",
        });
      },
      runAuth: () =>
        Promise.reject(new Error("must use the Fungi account owner")),
    },
  );
  expect(signedOut).toBe(true);
  expect(output).toContain("Signed out of Fungi.");
});

test("fungi run --workspace tells an unsigned user how to sign in and exits 1 without a stack", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-cli-run-"));
  let stderr = "";
  const stream = {
    write: (chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    },
  };
  const rejected = new ShiitakeError(
    "model",
    "rejected",
    "No signed-in model provider is available. Use your own ChatGPT subscription: /login in a Session, or fungi login --provider openai --auth-type oauth in the CLI. An API key or an extension's sign-in works too. For hosted Fungi: fungi login --provider fungi.",
  );
  try {
    await assert.rejects(
      runFungiCli(
        ["run", "--workspace", "hello"],
        {
          cwd: home,
          stderr: stream,
          authModels: {
            getAuth: () => Promise.resolve(undefined),
            getProviders: () => openaiProviders,
            checkAuth: () => Promise.resolve(undefined),
            login: () => Promise.reject(new Error("unused")),
            logout: () => Promise.resolve(),
          },
        },
        {
          createServiceManager: () => ({
            ...createPrivateLocalServiceManager({ home }),
            connect: () => Promise.reject(rejected),
          }),
        },
        home,
      ),
      (cause) => {
        stream.write(fungiCliFailureLine(cause));
        return cause === rejected;
      },
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  expect(stderr).toBe("fungi: No model connected. Run fungi login.\n");
  expect(stderr).not.toContain("model:rejected");
  expect(stderr).not.toMatch(/\n\s+at |Error:|terminal outcome/u);
});

test("fungi oyster and fungi app delegate to the owning packages at the released pins", async () => {
  const oysterVersion = z
    .looseObject({ version: z.string().min(1) })
    .parse(
      createRequire(import.meta.url)("../../../packages/oyster/package.json"),
    ).version;
  const createVersion = z
    .looseObject({ version: z.string().min(1) })
    .parse(
      createRequire(import.meta.url)(
        "../../../packages/create-fungi-app/package.json",
      ),
    ).version;
  const root = await mkdtemp(join(tmpdir(), "fungi-door-"));
  const calls: {
    command: string;
    args: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string>>;
  }[] = [];
  let code = 0;
  const run = async (argv: string[], cwd = root) => {
    let out = "";
    await runFungiCli(
      argv,
      {
        cwd,
        stdout: {
          write: (chunk: string | Uint8Array) => ((out += String(chunk)), true),
        },
      },
      { doorRunner: (call) => (calls.push(call), Promise.resolve(code)) },
      root,
    );
    return out;
  };
  const host = { FUNGI_HOST: `spore@${cliVersion}` };
  try {
    await run(["oyster", "try", "x", "--port", "1"]);
    expect(calls.pop()).toEqual({
      command: "npm",
      args: [
        "exec",
        "--yes",
        `--package=@fungi.computer/oyster@${oysterVersion}`,
        "--",
        "oyster",
        "try",
        "x",
        "--port",
        "1",
      ],
      cwd: root,
      env: host,
    });
    await run(["oyster", "install-apps", "--help"]);
    expect(calls.pop()?.args.slice(-2)).toEqual(["install-apps", "--help"]);
    await run(["app", "create", "my-app", "--no-install"]);
    expect(calls.pop()?.args).toEqual([
      "exec",
      "--yes",
      `--package=create-fungi-app@${createVersion}`,
      "--",
      "create-fungi-app",
      "my-app",
      "--no-install",
    ]);
    await run(["app", "install", "./dist"]);
    expect(calls.pop()?.args.slice(-3)).toEqual([
      "oyster",
      "install",
      "./dist",
    ]);
    // The group help is Spore's; it never starts a child.
    expect(await run(["oyster", "--help"])).toContain(
      "Usage: fungi oyster try [dir]",
    );
    expect(await run(["app"])).toContain("Usage: fungi app create [dir]");
    expect(await run(["help", "oyster"])).toContain(
      "fungi oyster install-apps",
    );
    expect(calls).toEqual([]);
    // Refusals carry the next step.
    await assert.rejects(run(["oyster", "bogus"]), {
      name: "DoorFailure",
      message: "Unknown oyster command: bogus",
      next: "Run fungi oyster --help",
    });
    await assert.rejects(run(["app", "dev"]), {
      name: "DoorFailure",
      message: "This folder is not a Fungi App",
      next: "Run fungi app create <dir>, or npm install here",
    });
    // Inside an App, dev runs the project's own fungi-app.
    await mkdir(join(root, "node_modules", ".bin"), { recursive: true });
    await writeFile(join(root, "node_modules", ".bin", "fungi-app"), "");
    await run(["app", "dev", "--port", "8800"]);
    expect(calls.pop()).toEqual({
      command: join(root, "node_modules", ".bin", "fungi-app"),
      args: ["dev", "--port", "8800"],
      cwd: root,
      env: host,
    });
    // A failing child's exit code becomes fungi's.
    code = 3;
    const before = process.exitCode;
    await run(["oyster", "try"]);
    expect(process.exitCode).toBe(3);
    process.exitCode = before ?? 0;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only the command boundary adds CLI guidance to an API-key refusal", () => {
  const refusal = new LocalApiKeyRefusal("rejected", "OpenAI", 401);
  expect(refusal.message).not.toContain("fungi login");
  expect(fungiCliFailureLine(refusal)).toBe(
    "fungi: OpenAI rejected this API key (HTTP 401). Run fungi login.\n",
  );
});

test("fungi doctor forwards its non-replacing policy to the service manager", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-doctor-policy-"));
  const manager = createPrivateLocalServiceManager({ home });
  const requests: Parameters<typeof manager.start>[0][] = [];
  const request = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      () => Promise.resolve(new Response(null, { status: 200 })),
      globalThis.fetch,
    ),
  );
  let output = "";
  try {
    await runFungiCli(
      ["doctor"],
      {
        cwd: home,
        interactive: false,
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
        authModels: {
          getAuth: () => Promise.resolve(undefined),
          getProviders: () => [],
          checkAuth: () => Promise.resolve(undefined),
          login: () => Promise.reject(new Error("unused")),
          logout: () => Promise.resolve(),
        },
      },
      {
        createServiceManager: () => ({
          ...manager,
          start: (options) => {
            requests.push(options);
            return Promise.resolve(localServiceReady);
          },
        }),
      },
      home,
    );
    expect(requests).toEqual([{ replaceRunning: false }]);
    expect(output).toContain("PASS Local diagnostics: ACTIVE");
  } finally {
    request.mockRestore();
    await rm(home, { recursive: true, force: true });
  }
});

test("standalone sign-in uses the fungi product name and respects quiet output", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    for (const quiet of [false, true]) {
      const sink = capture();
      await runFungiCli(
        ["login", "--provider", "openai", "--auth-type", "api_key"],
        {
          cwd: isolated.home,
          interactive: true,
          authOnly: true,
          quiet,
          stdout: sink.stdout,
        },
        { runAuth: () => Promise.resolve() },
        isolated.home,
      );
      expect(sink.text().includes("fungi · Sign in")).toBe(!quiet);
      expect(sink.text()).not.toContain("Shiitake");
    }
  } finally {
    await isolated.cleanup();
  }
});
