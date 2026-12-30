import { signalProcess } from "../../../tooling/proof-runner/process-group.mjs";
import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrivateLocalServiceStatus } from "@fungi.computer/truffle";
import { runFungiCli } from "../src/cli.js";
import {
  findReleaseInstall,
  pruneFungiUpdates,
  runFungiReleaseUpdate,
  restartUpdatedFungiService,
  releaseCommandTimeout,
  type CommandRunner,
  type ReleaseInstall,
} from "../src/update.js";
import {
  expectReportedVersion,
  reportedVersion,
} from "@fungi.computer/cli-version";

const install: ReleaseInstall = {
  method: "npm",
  prefix: "/opt/npm",
  version: "0.0.1",
  launcher: "/opt/npm/lib/node_modules/@fungi.computer/spore/dist/fungi.cjs",
  node: "/opt/node/bin/node",
};

/** npm and the installed launcher, answering from a table of releases. */
function fakeRelease(
  latest: string,
  broken: ReadonlySet<string> = new Set(),
  current = install.version,
) {
  const calls: string[] = [];
  let installed = current;
  const run: CommandRunner = (command) => {
    calls.push(command.join(" "));
    const [program, ...args] = command;
    if (program === "npm" && args[0] === "install") {
      const spec = args.at(-1) ?? "";
      installed = spec.slice(spec.lastIndexOf("@") + 1);
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    }
    if (program === install.node && args[1] === "--internal-update-status")
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ kind: "idle" }),
        stderr: "",
      });
    if (program === install.node && args[1] === "--version")
      return Promise.resolve(
        broken.has(installed)
          ? { code: 1, stdout: "", stderr: "crash" }
          : {
              code: 0,
              // The installed 0.5.0 can say Spore when verifying a rollback;
              // the newly installed CLI must satisfy older updaters' fungi line.
              stdout:
                installed === current
                  ? `Spore ${installed}\n`
                  : `fungi ${installed}\n`,
              stderr: "",
            },
      );
    return Promise.resolve({ code: 0, stdout: "", stderr: "" });
  };
  return {
    run,
    calls,
    installed: () => installed,
    registry: () => Promise.resolve(latest),
  };
}

test("update installs the npm latest release into the same global prefix", async () => {
  const updates = await mkdtemp(join(tmpdir(), "fungi-updates-"));
  const release = fakeRelease("0.0.2");
  const messages: string[] = [];
  try {
    await runFungiReleaseUpdate({
      notify: (message) => messages.push(message),
      registry: release.registry,
      run: release.run,
      install,
      updates,
    });
    expect(release.installed()).toBe("0.0.2");
    // Installation and version verification precede the new launcher's entry.
    // No old-process stop/start command or monorepo build belongs in this path.
    expect(release.calls).toEqual([
      "npm install --global --prefix /opt/npm --include=optional --no-audit --no-fund @fungi.computer/spore@0.0.2",
      `${install.node} ${install.launcher} --version`,
      `${install.node} ${install.launcher} --internal-update-status`,
      `${install.node} ${install.launcher} --internal-service-restart`,
    ]);
    expect(messages.at(-1)).toBe("fungi updated 0.0.1 → 0.0.2.");
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

test("installed version accepts only the complete published-updater handshake", () => {
  expect(expectReportedVersion("fungi 0.7.0\n", "0.7.0")).toBe(true);
  for (const stdout of [
    "Spore 0.7.0\n",
    "prefix fungi 0.7.0\n",
    "fungi 0.7.0 extra\n",
    "fungi 0.7.0 garbage\n",
    "fungi 0.7.1\n",
  ])
    expect(expectReportedVersion(stdout, "0.7.0")).toBe(false);
  expect(reportedVersion("Spore 0.5.0\n")).toEqual({
    label: "Spore",
    version: "0.5.0",
  });
});

test("the new installed CLI delegates replacement to its public version-checked ensure without a separate stop", async () => {
  const calls: string[] = [];
  const manager = {
    prepareUpdate: () => Promise.resolve({ kind: "idle" as const }),
    stop: () => {
      throw new Error("replacement belongs to start under the startup lock");
    },
    start: (): Promise<PrivateLocalServiceStatus> => {
      calls.push("start");
      return Promise.resolve({
        serviceId: "fixture",
        baseUrl: "http://localhost",
        pid: 123,
        protocol: 8,
        version: "fixture-new-launcher",
        diagnostics: { state: "active" },
      });
    },
  };
  await restartUpdatedFungiService(manager);
  expect(calls).toEqual(["start"]);
  const failure = new Error("The new launcher could not ensure its service");
  await assert.rejects(
    restartUpdatedFungiService({
      prepareUpdate: () => Promise.resolve({ kind: "idle" as const }),
      start: () => Promise.reject(failure),
    }),
    (cause) => cause === failure,
  );
});

test("a dead update owner leaves a reusable file lease", async () => {
  await mkdir(join(process.cwd(), ".botanical"), { recursive: true });
  const updates = await mkdtemp(
    join(process.cwd(), ".botanical/update-death-"),
  );
  const child = Bun.spawn(
    [
      process.execPath,
      new URL("./fixtures/update-lock-owner.ts", import.meta.url).pathname,
      join(updates, "update-owner.sqlite"),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  try {
    const reader = child.stdout.getReader();
    const first = await reader.read();
    reader.releaseLock();
    expect(new TextDecoder().decode(first.value)).toContain("locked");
    signalProcess(child.pid, "SIGKILL");
    await child.exited;
    const release = fakeRelease("0.0.2");
    await runFungiReleaseUpdate({
      install,
      updates,
      registry: release.registry,
      run: release.run,
      notify: () => undefined,
    });
    expect(release.installed()).toBe("0.0.2");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      signalProcess(child.pid, "SIGKILL");
      await child.exited;
    }
    await rm(updates, { recursive: true, force: true });
  }
});

const alternateMethods: readonly ("pnpm" | "bun")[] = ["pnpm", "bun"];
for (const method of alternateMethods) {
  test(`update delegates installation to ${method} before restarting`, async () => {
    await mkdir(join(process.cwd(), ".botanical"), { recursive: true });
    const updates = await mkdtemp(
      join(process.cwd(), ".botanical/update-manager-"),
    );
    const calls: string[] = [];
    try {
      await runFungiReleaseUpdate({
        install: { ...install, method },
        updates,
        registry: () => Promise.resolve("0.0.2"),
        run: (command) => {
          calls.push(command.join(" "));
          return Promise.resolve({
            code: 0,
            stdout:
              command.at(-1) === "--version"
                ? "fungi 0.0.2"
                : command.at(-1) === "--internal-update-status"
                  ? JSON.stringify({ kind: "idle" })
                  : "",
            stderr: "",
          });
        },
        notify: () => undefined,
      });
      expect(calls).toEqual([
        `${method} add --global @fungi.computer/spore@0.0.2`,
        `${install.node} ${install.launcher} --version`,
        `${install.node} ${install.launcher} --internal-update-status`,
        `${install.node} ${install.launcher} --internal-service-restart`,
      ]);
    } finally {
      await rm(updates, { recursive: true, force: true });
    }
  });
}

test("an up-to-date install changes nothing", async () => {
  const release = fakeRelease("0.0.1");
  const messages: string[] = [];
  await runFungiReleaseUpdate({
    registry: release.registry,
    notify: (message) => messages.push(message),
    run: release.run,
    install,
    updates: join(tmpdir(), "fungi-updates-missing"),
  });
  expect(release.calls.filter((call) => call.includes("install"))).toEqual([]);
  expect(messages.at(-1)).toBe("Spore 0.0.1 is the latest release.");
});

test("a release that does not start is rolled back to the previous version", async () => {
  const release = fakeRelease("0.0.2", new Set(["0.0.2"]));
  let failure: unknown;
  try {
    await runFungiReleaseUpdate({
      registry: release.registry,
      notify: () => undefined,
      run: release.run,
      install,
      updates: join(tmpdir(), "fungi-updates-missing"),
    });
  } catch (cause) {
    failure = cause;
  }
  expect(failure).toBeInstanceOf(Error);
  expect(String(failure)).toContain("Spore 0.0.1 is restored");
  expect(release.installed()).toBe("0.0.1");
});

test("a missing installed launcher receives manual reinstall guidance", async () => {
  let failure: unknown;
  try {
    await findReleaseInstall({});
  } catch (cause) {
    failure = cause;
  }
  expect(String(failure)).toContain("install.sh");
});

for (const version of ["not-a-version", "", "0.29"]) {
  test(`invalid installed version ${JSON.stringify(version)} gives plain guidance before registry access`, async () => {
    const updates = await mkdtemp(join(tmpdir(), "fungi-update-invalid-"));
    const release = fakeRelease("0.29.43");
    let registryCalls = 0;
    try {
      await assert.rejects(
        runFungiReleaseUpdate({
          install: { ...install, version },
          updates,
          run: release.run,
          registry: () => {
            registryCalls++;
            return release.registry();
          },
          notify: () => undefined,
        }),
        {
          name: "Error",
          message:
            "The installed Spore version is invalid. Reinstall Spore with your package manager, then run fungi update again.",
        },
      );
      expect(registryCalls).toBe(0);
      expect(release.calls).toEqual([]);
    } finally {
      await rm(updates, { recursive: true, force: true });
    }
  });

  test(`installed manifest version ${JSON.stringify(version)} is rejected before manager probes`, async () => {
    const state = join(process.cwd(), ".botanical");
    await mkdir(state, { recursive: true });
    const root = await mkdtemp(join(state, "invalid-installed-version-"));
    const launcher = join(root, "dist/fungi.cjs");
    let managerCalls = 0;
    try {
      await mkdir(join(root, "dist"));
      await writeFile(launcher, "// Installed launcher fixture.\n");
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ name: "@fungi.computer/spore", version }),
      );
      await assert.rejects(
        findReleaseInstall(
          { FUNGI_LAUNCHER: launcher, FUNGI_LAUNCHER_NODE: install.node },
          () => {
            managerCalls++;
            return Promise.resolve({ code: 1, stdout: "", stderr: "" });
          },
        ),
        {
          name: "Error",
          message:
            "The installed Spore version is invalid. Reinstall Spore with your package manager, then run fungi update again.",
        },
      );
      expect(managerCalls).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("a failed idle check says the release is installed and names the cause once", async () => {
  const updates = await mkdtemp(join(tmpdir(), "fungi-update-check-"));
  const release = fakeRelease("0.0.2");
  try {
    await assert.rejects(
      runFungiReleaseUpdate({
        install,
        updates,
        registry: release.registry,
        notify: () => undefined,
        run: (command, env) =>
          command.at(-1) === "--internal-update-status"
            ? Promise.resolve({
                code: 1,
                stdout: "",
                stderr: "fungi: the check broke\n",
              })
            : release.run(command, env),
      }),
      {
        message:
          "Fungi 0.0.2 is installed, but it could not confirm that every Session is idle. No process was stopped.\nthe check broke",
      },
    );
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

test("a restart failure reports the installed release without claiming success or rolling it back", async () => {
  const updates = await mkdtemp(join(tmpdir(), "fungi-update-restart-"));
  const release = fakeRelease("0.0.2");
  const messages: string[] = [];
  try {
    await assert.rejects(
      runFungiReleaseUpdate({
        install,
        updates,
        registry: release.registry,
        notify: (message) => messages.push(message),
        run: (command, env) =>
          command.at(-1) === "--internal-service-restart"
            ? Promise.resolve({
                code: 1,
                stdout: "",
                stderr: "service unavailable",
              })
            : release.run(command, env),
      }),
      /0.0.2 is installed, but its service could not restart/,
    );
    expect(release.installed()).toBe("0.0.2");
    expect(
      messages.some((message) => message.startsWith("fungi updated")),
    ).toBe(false);
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

test("pruning keeps the active build and the newest previous one", async () => {
  const updates = await mkdtemp(join(tmpdir(), "fungi-updates-"));
  try {
    for (const [index, name] of ["a", "b", "c", "d"].entries()) {
      await mkdir(join(updates, name, "package"), { recursive: true });
      const time = new Date(Date.UTC(2026, 0, index + 1));
      await utimes(join(updates, name), time, time);
    }
    await writeFile(join(updates, "update-owner.sqlite"), "");
    await pruneFungiUpdates(
      updates,
      join(updates, "a", "package/dist/fungi.cjs"),
    );
    expect((await readdir(updates)).sort()).toEqual([
      "a",
      "d",
      "update-owner.sqlite",
    ]);
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

test("a competing update is refused before it can invoke npm", async () => {
  const updates = await mkdtemp(join(tmpdir(), "fungi-updates-"));
  const release = fakeRelease("0.0.2");
  let unblock: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let entered: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const first = runFungiReleaseUpdate({
    registry: release.registry,
    install,
    updates,
    notify: () => undefined,
    run: async (command, env) => {
      entered?.();
      await blocked;
      return release.run(command, env);
    },
  });
  try {
    await started;
    const second = fakeRelease("0.0.2");
    await assert.rejects(
      runFungiReleaseUpdate({
        registry: second.registry,
        install,
        updates,
        notify: () => undefined,
        run: second.run,
      }),
    );
    expect(second.calls).toEqual([]);
  } finally {
    unblock?.();
    await first;
    await rm(updates, { recursive: true, force: true });
  }
});

test("a compiled install.sh launcher gets reinstall guidance before any write", async () => {
  await assert.rejects(
    findReleaseInstall({
      FUNGI_LAUNCHER: "/home/user/.fungi/bin/fungi",
      FUNGI_LAUNCHER_NODE: "/home/user/.fungi/bin/fungi",
    }),
    /run the install command again/,
  );
});

test("rollback never claims restoration when the previous version cannot start", async () => {
  const updates = await mkdtemp(join(tmpdir(), "fungi-updates-"));
  const release = fakeRelease("0.0.2", new Set(["0.0.1", "0.0.2"]));
  try {
    await assert.rejects(
      runFungiReleaseUpdate({
        install,
        updates,
        run: release.run,
        registry: release.registry,
        notify: () => undefined,
      }),
      /could not be verified/,
    );
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

for (const [current, latest] of [
  ["0.29.42-ftux.2", "0.29.41"],
  ["0.29.42", "0.29.42-ftux.9"],
  ["0.29.42-ftux.10", "0.29.42-ftux.2"],
] as const) {
  test(`update keeps newer ${current} instead of latest ${latest}`, async () => {
    const updates = await mkdtemp(join(tmpdir(), "fungi-update-newer-"));
    const release = fakeRelease(latest, new Set(), current);
    const messages: string[] = [];
    try {
      await runFungiReleaseUpdate({
        notify: (message) => messages.push(message),
        registry: release.registry,
        run: release.run,
        install: { ...install, version: current },
        updates,
      });
      expect(release.installed()).toBe(current);
      expect(release.calls).toEqual([]);
      expect(messages.at(-1)).toBe(
        `Spore ${current} is newer than the latest release (${latest}).`,
      );
    } finally {
      await rm(updates, { recursive: true, force: true });
    }
  });
}

for (const [current, latest] of [
  ["0.29.42-ftux.2", "0.29.42"],
  ["0.29.42-ftux.2", "0.29.42-ftux.10"],
] as const) {
  test(`update advances ${current} to ${latest} by SemVer precedence`, async () => {
    const updates = await mkdtemp(join(tmpdir(), "fungi-update-semver-"));
    const release = fakeRelease(latest, new Set(), current);
    try {
      await runFungiReleaseUpdate({
        notify: () => undefined,
        registry: release.registry,
        run: release.run,
        install: { ...install, version: current },
        updates,
      });
      expect(release.installed()).toBe(latest);
      expect(release.calls[0]).toContain(`@fungi.computer/spore@${latest}`);
    } finally {
      await rm(updates, { recursive: true, force: true });
    }
  });
}

test("update ignores build metadata when release precedence is equal", async () => {
  const current = "0.29.42+local.1";
  const updates = await mkdtemp(join(tmpdir(), "fungi-update-metadata-"));
  const release = fakeRelease("0.29.42+registry.9", new Set(), current);
  try {
    await runFungiReleaseUpdate({
      notify: () => undefined,
      registry: release.registry,
      run: release.run,
      install: { ...install, version: current },
      updates,
    });
    expect(release.installed()).toBe(current);
    expect(release.calls).toEqual([]);
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

test("update installs an older latest only with an explicit downgrade request", async () => {
  const current = "0.29.42-ftux.2";
  const latest = "0.29.41";
  const updates = await mkdtemp(join(tmpdir(), "fungi-update-downgrade-"));
  const release = fakeRelease(latest, new Set(), current);
  try {
    await runFungiReleaseUpdate({
      notify: () => undefined,
      registry: release.registry,
      run: release.run,
      install: { ...install, version: current },
      updates,
      allowDowngrade: true,
    });
    expect(release.installed()).toBe(latest);
    expect(release.calls[0]).toContain(`@fungi.computer/spore@${latest}`);
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

test("the CLI requires an explicit --allow-downgrade and forwards its choice", async () => {
  const home = await mkdtemp(join(tmpdir(), "fungi-update-cli-"));
  const choices: boolean[] = [];
  const overrides = {
    runReleaseUpdate: (
      options: Parameters<typeof runFungiReleaseUpdate>[0],
    ) => {
      choices.push(options.allowDowngrade === true);
      return Promise.resolve();
    },
  };
  try {
    await runFungiCli(["update"], {}, overrides, home);
    await runFungiCli(["update", "--allow-downgrade"], {}, overrides, home);
    expect(choices).toEqual([false, true]);
    await assert.rejects(
      runFungiCli(
        ["sessions", "list", "--allow-downgrade"],
        {},
        overrides,
        home,
      ),
      /only valid with fungi update/,
    );
    await assert.rejects(
      runFungiCli(["doctor", "--allow-downgrade"], {}, overrides, home),
      /only valid with fungi update/,
    );
    await assert.rejects(
      runFungiCli(
        ["update", "--from-source", "/unused", "--allow-downgrade"],
        {},
        overrides,
        home,
      ),
      /cannot be combined/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("an updater cannot replace the shared service while another window's Session is busy", async () => {
  const state = join(process.cwd(), ".botanical");
  await mkdir(state, { recursive: true });
  const updates = await mkdtemp(join(state, "update-busy-window-"));
  const release = fakeRelease("0.0.2");
  let interrupted = false;
  const manager = {
    prepareUpdate: () => Promise.resolve({ kind: "busy" as const }),
    start: () => {
      interrupted = true;
      throw new Error("another window's running turn was interrupted");
    },
  };
  try {
    await assert.rejects(
      runFungiReleaseUpdate({
        install,
        updates,
        registry: release.registry,
        notify: () => undefined,
        run: async (command, env) => {
          if (command.at(-1) !== "--internal-service-restart")
            return release.run(command, env);
          try {
            await restartUpdatedFungiService(manager);
            return { code: 0, stdout: "", stderr: "" };
          } catch (cause) {
            return { code: 1, stdout: "", stderr: String(cause) };
          }
        },
      }),
    );
    expect(interrupted).toBe(false);
    expect(release.installed()).toBe("0.0.2");
  } finally {
    await rm(updates, { recursive: true, force: true });
  }
});

for (const cancel of [false, true]) {
  test(`the release updater ${cancel ? "cancels" : "waits out"} another window's busy Session before handoff`, async () => {
    await mkdir(join(process.cwd(), ".botanical"), { recursive: true });
    const updates = await mkdtemp(
      join(process.cwd(), ".botanical/update-shared-wait-"),
    );
    const release = fakeRelease("0.0.2");
    const messages: string[] = [];
    let busy = true;
    let handoffs = 0;
    try {
      await runFungiReleaseUpdate({
        install,
        updates,
        registry: release.registry,
        notify: (message) => messages.push(message),
        run: (command, env) => {
          if (command.at(-1) === "--internal-update-status")
            return Promise.resolve({
              code: 0,
              stdout: JSON.stringify({ kind: busy ? "busy" : "idle" }),
              stderr: "",
            });
          if (command.at(-1) === "--internal-service-restart") {
            expect(busy).toBe(false);
            handoffs++;
          }
          return release.run(command, env);
        },
        waitForIdle: async (wait) => {
          const controller = new AbortController();
          if (cancel) controller.abort();
          else busy = false;
          return wait(controller.signal);
        },
      });
      expect(handoffs).toBe(cancel ? 0 : 1);
      expect(release.installed()).toBe("0.0.2");
      expect(
        messages.some((message) =>
          message.includes(cancel ? "cancelled" : "fungi updated"),
        ),
      ).toBe(true);
    } finally {
      await rm(updates, { recursive: true, force: true });
    }
  });
}

test("the global installed-launcher readiness check has a bounded command timeout", () => {
  expect(
    releaseCommandTimeout([
      install.node,
      install.launcher,
      "--internal-update-status",
    ]),
  ).toBe(15_000);
});
