import assert from "node:assert/strict";
import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { runFungiCli } from "../src/cli.js";
import { finishedChild } from "./child-hang-limit.js";
import {
  createIsolatedCliEnvironment,
  hideFoldersFromChild,
} from "./cli-test-isolation.js";

test("fungi account --json reads the isolated home's Fungi account", async () => {
  // The unit runner owns a temporary HOME; never read a real ~/.fungi.
  assert.match(homedir(), /fungi-tui-unit-home-/u);
  let output = "";
  const io = {
    stdout: {
      write: (chunk: string) => {
        output += chunk;
        return true;
      },
    },
  };
  await runFungiCli(["account", "--json"], io);
  assert.deepEqual(JSON.parse(output), { schemaVersion: 1, signedIn: false });
  await assert.rejects(
    runFungiCli(["account", "use-team"], io),
    /Usage: fungi account/u,
  );
  await assert.rejects(
    runFungiCli(["account", "teams", "--cd", "."], io),
    /accepts only --json/u,
  );
});

test("fresh account and teams commands both exit 0 and say not signed in", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    for (const args of [["account"], ["account", "teams"]]) {
      const child = Bun.spawn(
        [
          process.execPath,
          new URL("../src/cli.tsx", import.meta.url).pathname,
          ...args,
        ],
        {
          env: isolated.env,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const { exitCode, stdout, stderr } = await finishedChild(child);
      assert.equal(exitCode, 0);
      assert.equal(
        stdout,
        "Not signed in to Fungi. Run fungi login --provider fungi.\n",
      );
      assert.equal(stderr, "");
    }
  } finally {
    await isolated.cleanup();
  }
});

async function sandboxedCli(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  preload?: string,
) {
  const child = Bun.spawn(
    [
      process.execPath,
      ...(preload === undefined ? [] : ["--preload", preload]),
      new URL("../src/cli.tsx", import.meta.url).pathname,
      ...args,
    ],
    { env, stdout: "pipe", stderr: "pipe" },
  );
  return finishedChild(child);
}

const signInHidden =
  "The sandbox hides your sign-in from Agents. Run this in your own terminal.";

/** What both sandboxes tell their Agents' commands. */
const sandboxed = (env: NodeJS.ProcessEnv) => ({
  ...env,
  FUNGI_SANDBOX: "workspace",
});

test("a hidden sign-in is named, and mcp show still answers", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    const preload = await hideFoldersFromChild(isolated.home);
    for (const args of [
      ["status"],
      ["account"],
      ["account", "teams"],
      ["account", "use-team", "team_1"],
    ]) {
      const result = await sandboxedCli(sandboxed(isolated.env), args, preload);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.match(result.stderr, new RegExp(signInHidden, "u"));
      assert.doesNotMatch(result.stdout, /signed in/iu);
    }
    const show = await sandboxedCli(
      isolated.env,
      ["mcp", "show", "-C", isolated.home],
      preload,
    );
    assert.equal(show.exitCode, 0, show.stderr);
    assert.match(show.stdout, /^No Team MCP selected for /u);
  } finally {
    await isolated.cleanup();
  }
}, 60_000);

test("a refusal with EACCES names the hidden sign-in too", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    const preload = await hideFoldersFromChild(isolated.home, "EACCES");
    const result = await sandboxedCli(
      sandboxed(isolated.env),
      ["account"],
      preload,
    );
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, new RegExp(signInHidden, "u"));
  } finally {
    await isolated.cleanup();
  }
}, 60_000);

const serviceCommands = [
  ["sessions", "list"],
  ["sessions", "status"],
  ["computers"],
  ["run", "hi"],
  ["stop"],
];

test.each(["EPERM", "covered"] as const)(
  "every command that needs the service names a %s service folder",
  async (hidden) => {
    const isolated = await createIsolatedCliEnvironment();
    try {
      await mkdir(join(isolated.home, ".fungi", "service"), {
        recursive: true,
      });
      const preload = await hideFoldersFromChild(isolated.home, hidden);
      for (const args of serviceCommands) {
        const result = await sandboxedCli(
          { ...isolated.env, FUNGI_SANDBOX: "workspace" },
          args,
          preload,
        );
        assert.equal(result.exitCode, 1, args.join(" "));
        assert.match(result.stderr, new RegExp(signInHidden, "u"));
        assert.doesNotMatch(result.stderr, /EPERM|refused,/u, args.join(" "));
      }
    } finally {
      await isolated.cleanup();
    }
  },
  60_000,
);

test("without a sandbox a refusal names its real cause", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    await mkdir(join(isolated.home, ".fungi", "service"), { recursive: true });
    const preload = await hideFoldersFromChild(isolated.home, "EACCES");
    for (const [args, path] of [
      [["sessions", "list"], join(".fungi", "service")],
      [["stop"], join(".fungi", "service")],
      [["account"], join(".config", "fungi")],
    ] as const) {
      const result = await sandboxedCli(isolated.env, args, preload);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.doesNotMatch(result.stderr, /sandbox/u, args.join(" "));
      assert.match(result.stderr, /permission denied \(EACCES\)/u);
      assert.ok(result.stderr.includes(join(isolated.home, path)));
    }
  } finally {
    await isolated.cleanup();
  }
}, 60_000);

// A real read-only folder; root would write to it anyway.
test.skipIf(process.getuid?.() === 0)(
  "a read-only home without a sandbox is not called a sandbox",
  async () => {
    const isolated = await createIsolatedCliEnvironment();
    try {
      await mkdir(join(isolated.home, ".fungi"), { recursive: true });
      await chmod(join(isolated.home, ".fungi"), 0o500);
      for (const args of [["stop"], ["sessions", "list"]]) {
        const result = await sandboxedCli(isolated.env, args);
        assert.equal(result.exitCode, 1, args.join(" "));
        assert.doesNotMatch(result.stderr, /sandbox/u, args.join(" "));
        assert.match(result.stderr, /EACCES|permission denied/u);
        assert.ok(result.stderr.includes(join(isolated.home, ".fungi")));
      }
    } finally {
      await chmod(join(isolated.home, ".fungi"), 0o700);
      await isolated.cleanup();
    }
  },
  60_000,
);

test("Linux covers the folder with an empty one, which is not signed out", async () => {
  const isolated = await createIsolatedCliEnvironment();
  try {
    await mkdir(join(isolated.home, ".config", "fungi"), { recursive: true });
    const result = await sandboxedCli(
      { ...isolated.env, FUNGI_SANDBOX: "workspace" },
      ["account"],
    );
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, new RegExp(signInHidden, "u"));
  } finally {
    await isolated.cleanup();
  }
});

test("account exposes no subscription credential import commands", async () => {
  for (const command of ["use-credential", "prepare-credential"]) {
    let output = "";
    const io = {
      stdout: {
        write: (chunk: string) => {
          output += chunk;
          return true;
        },
      },
    };
    await assert.rejects(
      runFungiCli(["account", command, "--provider", "anthropic"], io),
      {
        name: "Error",
        message:
          "Usage: fungi account [--json] | teams [--json] | use-team <team-id> | balance [--json]",
      },
    );
    assert.equal(output, "");
  }
  await assert.rejects(
    runFungiCli(["account", "--from-file", "-"]),
    /--from-file is only valid with mcp use/u,
  );
});
