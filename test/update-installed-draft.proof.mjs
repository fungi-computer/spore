import { proofWorkDir } from "../../../tooling/proof-workdir/proof-workdir.mjs";
import { signalProcess } from "../../../tooling/proof-runner/process-group.mjs";
import assert from "node:assert/strict";
import console from "node:console";
import { spawn, sleep, which, file } from "bun";
import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  copyFile,
  cp,
  mkdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import semver from "semver";
import { createPrivateLocalServiceManager } from "@fungi.computer/truffle/service";
import { openLocalTerminal } from "../src/button/local-terminal.js";
import { runFungiReleaseUpdate } from "../src/update.js";
import { hasLiveReplacementDraft } from "./fixtures/update-installed-observation.mjs";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.ts";

const require = createRequire(import.meta.url);
const repository = resolve(import.meta.dir, "../../..");
await using proofWork = await proofWorkDir(
  join(repository, ".botanical"),
  "update-installed-",
);
const work = proofWork.work;
const isolated = await createIsolatedCliEnvironment();
const home = isolated.home;
const project = join(work, "project");
const prefix = join(work, "prefix");
const installed = join(prefix, "lib/node_modules/@fungi.computer/spore");
const launcher = join(installed, "dist/fungi.cjs");
const cli = join(installed, "dist/cli.js");
const bin = join(work, "bin");
const gate = join(work, "installed.ready");
const trace = join(work, "processes.jsonl");
const sourceNode = await realpath(which("node"));
const node = join(bin, "node");
const preload = fileURLToPath(
  new URL("./fixtures/update-registry-preload.mjs", import.meta.url),
);
const savedEnvironment = { ...process.env };
const recordSchema = z.object({
  pid: z.number(),
  version: z.string(),
  serviceId: z.string(),
  baseUrl: z.string(),
});
const readRecord = async () =>
  recordSchema.parse(
    JSON.parse(
      await readFile(join(home, ".fungi/service/service.json"), "utf8"),
    ),
  );
const hash = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
const proofPath = z
  .enum(["npm-direct", "probe-failure", "fungi-update"])
  .parse(process.env.UPDATE_PROOF_PATH ?? "npm-direct");
const outage =
  /The service stopped|Reconnecting to the service|Restart the service|● failed|● reconnecting/;
const frames = [];
let stopFrames;
let previousFrame;
const recordFrame = () => {
  const rendered = frame();
  if (rendered === previousFrame) return;
  previousFrame = rendered;
  frames.push({
    at: Date.now(),
    frame: rendered,
    outage: outage.test(rendered),
  });
};
let terminal;
let connected;
let otherWindow;
let otherSession;
let busyService;
let stopOtherFrames;
const busyStarted = join(work, "other-window.started");
const busyReleased = join(work, "other-window.released");
let before;
let after;
const receipts = [];
const windowFrame = (window) =>
  window
    .read()
    .rows.map((row) => row.map((cell) => cell.text).join(""))
    .join("\n");
const frame = () => (terminal === undefined ? "" : windowFrame(terminal));
async function until(label, check, milliseconds = 15_000) {
  const deadline = Date.now() + milliseconds;
  while (!(await check())) {
    if (Date.now() >= deadline) {
      if (frame().includes("Connection unavailable")) {
        terminal.write("d");
        await sleep(100);
      }
      await writeFile(join(work, "failed-frame.txt"), frame());
      throw new Error(`${label} timed out; evidence: ${work}`);
    }
    await sleep(15);
  }
}
async function capture(label, rendered = frame()) {
  const path = join(work, `${label}.txt`);
  await writeFile(path, rendered);
  receipts.push({ label, at: new Date().toISOString(), path });
}
async function invoke(args, env = isolated.env) {
  const child = spawn(args, {
    cwd: project,
    env: {
      ...env,
      BUN_OPTIONS: process.env.BUN_OPTIONS,
      FUNGI_UPDATE_PROOF_TRACE: trace,
      FUNGI_UPDATE_PROOF_CLI: cli,
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new globalThis.Response(child.stdout).text(),
    new globalThis.Response(child.stderr).text(),
  ]);
  assert.ok(
    code === 0 || (code === 3 && args.includes("--internal-service-restart")),
    stderr,
  );
  return { code, stdout, stderr };
}

async function stopProofService(pid) {
  try {
    signalProcess(pid, "SIGTERM");
  } catch (cause) {
    if (cause?.code !== "ESRCH") throw cause;
  }
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      signalProcess(pid, 0);
    } catch (cause) {
      if (cause?.code === "ESRCH") break;
      throw cause;
    }
    if (Date.now() >= deadline) {
      signalProcess(pid, "SIGKILL");
      break;
    }
    await sleep(20);
  }
}

try {
  await mkdir(home, { recursive: true });
  await mkdir(project);
  await mkdir(bin);
  // The launcher reports process.execPath. Keep Node beside the isolated npm
  // probe so managerEnvironment's Node-directory preference cannot reach a
  // developer's real package-manager installation.
  await copyFile(sourceNode, node);
  await chmod(node, 0o755);
  await cp(join(repository, ".botanical/fungi-cli-package"), installed, {
    recursive: true,
  });
  for (const name of [
    "@opentui/core",
    "@opencode-ai/pty",
    "miniflare",
    "@napi-rs/keyring",
  ]) {
    const target = join(installed, "node_modules", name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(
      await realpath(
        join(
          repository,
          name === "miniflare" || name === "@napi-rs/keyring"
            ? "runtimes/local/node_modules"
            : "apps/tui/node_modules",
          name,
        ),
      ),
      target,
    );
  }
  const bunRequire = createRequire(require.resolve("bun/package.json"));
  const ptyRequire = createRequire(require.resolve("@opencode-ai/pty"));
  for (const [name, source] of [
    [
      "@oven/bun-linux-x64",
      dirname(bunRequire.resolve("@oven/bun-linux-x64/package.json")),
    ],
    [
      "@opencode-ai/pty-linux-x64-gnu",
      dirname(
        ptyRequire.resolve("@opencode-ai/pty-linux-x64-gnu/package.json"),
      ),
    ],
    [
      "@fungi.computer/spore-native-linux-x64",
      join(repository, ".botanical/fungi-cli-native-linux-x64"),
    ],
  ]) {
    const target = join(installed, "node_modules", name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(source, target);
  }
  const manifest = JSON.parse(
    await readFile(join(installed, "package.json"), "utf8"),
  );
  const newVersion = semver.inc(manifest.version, "patch");
  assert.ok(newVersion);
  // Two disposable releases of the current implementation. A content change
  // gives the real launcher a different build identity, without editing source.
  await writeFile(
    join(installed, "package.json"),
    JSON.stringify({ ...manifest, version: manifest.version }),
  );
  await appendFile(cli, "\n// isolated previous-release identity\n");
  // npm's bin-link step makes installed entrypoints executable.
  await chmod(launcher, 0o755);
  const oldBuild = await hash(cli);
  const newBuild = await hash(
    join(repository, ".botanical/fungi-cli-package/dist/cli.js"),
  );
  assert.notEqual(oldBuild, newBuild);
  await symlink(launcher, join(bin, "fungi"));
  // Only manager discovery is simulated; installation below uses the injected
  // package-runner boundary and copies only into this disposable prefix.
  await writeFile(
    join(bin, "npm"),
    `#!${node}\nimport fs from "node:fs";\nconst args=process.argv.slice(2);\nif(args[0]==="root"){const end=Date.now()+4500;while(!fs.existsSync(${JSON.stringify(gate)})&&Date.now()<end)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);console.log(${JSON.stringify(join(prefix, "lib/node_modules"))});}\nelse if(args[0]==="prefix")console.log(${JSON.stringify(prefix)});\nelse process.exit(1);\n`,
  );
  await chmod(join(bin, "npm"), 0o755);
  for (const name of ["pnpm", "bun"]) {
    await writeFile(
      join(bin, name),
      "#!/bin/sh\nprintf '/not-this-install\\n'\n",
    );
    await chmod(join(bin, name), 0o755);
  }
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    PATH: `${bin}:${savedEnvironment.PATH}`,
    BUN_OPTIONS: `--preload=${preload}`,
    FUNGI_UPDATE_PROOF_TRACE: trace,
    FUNGI_UPDATE_PROOF_CLI: cli,
    FUNGI_BUNDLED_CLI: cli,
    FUNGI_BUNDLED_BUILD_ID: oldBuild,
  });
  const linkedLauncher = which("fungi", { PATH: process.env.PATH });
  assert.ok(linkedLauncher);
  assert.equal(await realpath(linkedLauncher), launcher);
  const manager = createPrivateLocalServiceManager({
    home,
    directory: join(home, ".fungi/service"),
  });
  if (proofPath === "fungi-update") {
    busyService = spawn(
      [
        process.execPath,
        fileURLToPath(
          new URL("./fixtures/update-busy-service.mjs", import.meta.url),
        ),
        "--internal-service",
        join(home, ".fungi/service"),
        busyStarted,
        busyReleased,
      ],
      {
        cwd: project,
        env: {
          ...process.env,
          ...isolated.env,
          BUN_OPTIONS: "",
          FUNGI_BUNDLED_BUILD_ID: oldBuild,
          FUNGI_BUNDLED_CLI: cli,
        },
        stdout: "ignore",
        stderr: file(join(work, "busy-service.stderr")),
      },
    );
    await until(
      "busy fixture service",
      async () => (await manager.status()) !== undefined,
    );
  }
  // The ordinary first-Agent caller uses connect; createSession requires an
  // existing Agent database path and is only for another Session in that Agent.
  connected = await manager.connect({
    invocationRoot: project,
  });
  before = await readRecord();
  assert.equal(before.version, oldBuild);
  const originalAddress = connected.session.address;
  terminal = await openLocalTerminal({
    columns: 160,
    rows: 48,
    program: {
      command: [
        node,
        launcher,
        "sessions",
        "resume",
        connected.sessionId,
        "-C",
        project,
      ],
      cwd: project,
      env: {
        ...isolated.env,
        BUN_OPTIONS: process.env.BUN_OPTIONS,
        FUNGI_UPDATE_PROOF_TRACE: trace,
        FUNGI_UPDATE_PROOF_CLI: cli,
      },
    },
  });
  await until("old installed composer", () => frame().includes("● idle"));
  terminal.write("Unsubmitted before update");
  await until("first draft", () =>
    frame().includes("Unsubmitted before update"),
  );
  await capture("before-update");
  if (proofPath === "fungi-update") {
    otherSession = await manager.createSession({
      invocationRoot: project,
      databasePath: connected.databasePath,
      requestId: "busy-update-window",
    });
    otherWindow = await openLocalTerminal({
      columns: 160,
      rows: 48,
      program: {
        command: [
          node,
          launcher,
          "sessions",
          "resume",
          otherSession.sessionId,
          "-C",
          project,
        ],
        cwd: project,
        env: {
          ...isolated.env,
          BUN_OPTIONS: process.env.BUN_OPTIONS,
          FUNGI_UPDATE_PROOF_TRACE: trace,
          FUNGI_UPDATE_PROOF_CLI: cli,
        },
      },
    });
    await until("other window idle", () =>
      windowFrame(otherWindow).includes("● idle"),
    );
    stopOtherFrames = otherWindow.subscribe(() => {
      const rendered = windowFrame(otherWindow);
      frames.push({
        at: Date.now(),
        frame: rendered,
        outage: outage.test(rendered),
        window: "other",
      });
    });
    await otherSession.session.send(
      "Wait until the updater has been cancelled.",
      { requestId: "busy-before-update" },
    );
    await until("other window running turn", () => existsSync(busyStarted));
  }
  const calls = [];
  stopFrames = terminal.subscribe(recordFrame);
  recordFrame();
  if (proofPath === "fungi-update") {
    await runFungiReleaseUpdate({
      install: {
        method: "npm",
        prefix,
        launcher,
        node,
        version: manifest.version,
      },
      updates: join(home, ".fungi/updates"),
      registry: () => Promise.resolve(newVersion),
      notify: (message) => calls.push(message),
      run: async (command, env) => {
        if (command[0] === "npm") {
          assert.equal(command.at(-1), `@fungi.computer/spore@${newVersion}`);
          await cp(
            join(repository, ".botanical/fungi-cli-package"),
            installed,
            {
              recursive: true,
            },
          );
          await writeFile(
            join(installed, "package.json"),
            JSON.stringify({ ...manifest, version: newVersion }),
          );
          await chmod(launcher, 0o755);
          return { code: 0, stdout: "", stderr: "" };
        }
        assert.equal(command[0], node);
        assert.equal(command[1], launcher);
        const result = await invoke(command, isolated.environment(env));
        return {
          code: result.code,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      },
    });
    after = await readRecord();
    assert.equal(
      after.pid,
      before.pid,
      "updater leaves another window's running turn alive",
    );
    assert.equal(after.serviceId, before.serviceId);
    assert.ok(calls.some((message) => message.includes("Fungi is updating…")));
  } else {
    await cp(join(repository, ".botanical/fungi-cli-package"), installed, {
      recursive: true,
    });
    await writeFile(
      join(installed, "package.json"),
      JSON.stringify({ ...manifest, version: newVersion }),
    );
    await chmod(launcher, 0o755);
    after = await readRecord();
    assert.equal(after.pid, before.pid);
    assert.equal(after.serviceId, before.serviceId);
    if (proofPath === "probe-failure") {
      const bundle = await readFile(cli, "utf8");
      assert.ok(bundle.startsWith("#!"));
      const firstLine = bundle.indexOf("\n") + 1;
      await writeFile(
        cli,
        bundle.slice(0, firstLine) +
          `if (process.argv[2] === "sessions" && process.argv[3] === "status") {
  process.stderr.write("ProbeRefused\\n");
  process.exit(1);
}
` +
          bundle.slice(firstLine),
      );
    }
  }
  await writeFile(gate, "installed");
  if (proofPath === "fungi-update") {
    await assert.rejects(
      manager.stop(before.serviceId, { whenIdle: true }),
      /still working.*run fungi stop/u,
    );
    // A second invocation uses the newly installed launcher. Its home upgrade
    // preflight must not stop the old service before update checks idleness.
    await invoke(
      [launcher, "update"],
      isolated.environment({ PATH: process.env.PATH }),
    );
    assert.equal((await readRecord()).pid, before.pid);
    const click = (window, label) => {
      const rows = windowFrame(window).split("\n");
      const y = rows.findIndex((row) => row.includes(label));
      assert.ok(y >= 0, label);
      const x = rows[y].indexOf(label);
      window.write(`\x1b[<0;${x + 2};${y + 1}M\x1b[<0;${x + 2};${y + 1}m`);
    };
    await until(
      "both windows offer the installed update",
      () =>
        frame().includes("Restart to update") &&
        windowFrame(otherWindow).includes("Restart to update"),
    );
    click(terminal, "Restart to update");
    click(otherWindow, "Restart to update");
    await until(
      "both windows wait with Cancel",
      () =>
        frame().includes("Cancel") &&
        windowFrame(otherWindow).includes("Cancel"),
    );
    assert.ok(frame().includes("Fungi is updating…"));
    click(terminal, "Cancel");
    click(otherWindow, "Cancel");
    await until(
      "cancel restores restart offers",
      () =>
        frame().includes("Restart to update") &&
        windowFrame(otherWindow).includes("Restart to update"),
    );
    await writeFile(busyReleased, "finish normally");
    await until("other window's turn completes normally", () =>
      windowFrame(otherWindow).includes("Other window completed"),
    );
    await sleep(1_200);
    assert.equal(
      (await readRecord()).pid,
      before.pid,
      "Cancel suppresses the automatic retry after idleness",
    );
    assert.equal(otherWindow.read().live, true);
    await otherWindow.close();
    stopOtherFrames();
    await otherSession.close();
  }
  await until("production restart notice", () =>
    frame().includes("Restart to update"),
  );
  terminal.write(" plus newer typing");
  const draft = "Unsubmitted before update plus newer typing";
  await until("latest draft", () => frame().includes(draft));
  await capture("installed-before-action");
  const rows = frame().split("\n");
  const y = rows.findIndex((row) => row.includes("Restart to update"));
  const x = rows[y].indexOf("Restart to update");
  terminal.write(`\x1b[<0;${x + 2};${y + 1}M\x1b[<0;${x + 2};${y + 1}m`);
  if (proofPath === "probe-failure") {
    await until("probe failure toast", () => frame().includes("ProbeRefused"));
    await sleep(500);
    const failed = frame();
    assert.equal(failed.split("ProbeRefused").length - 1, 1);
    assert.ok(failed.includes("Retry"));
    assert.ok(failed.includes(draft));
    assert.equal(terminal.read().live, true);
    assert.equal((await readRecord()).pid, before.pid);
    const invocations = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(
      invocations.filter(
        (entry) => entry.args[1] === "sessions" && entry.args[2] === "resume",
      ).length,
      1,
    );
  } else {
    let liveReplacementFrame;
    await until("replacement TUI live with hydrated latest draft", async () => {
      const service = await readRecord().catch((cause) => {
        if (cause?.code === "ENOENT") return undefined;
        throw cause;
      });
      const lines = (await readFile(trace, "utf8")).trim().split("\n");
      const invocations = lines.map((line) => JSON.parse(line));
      const probes = new Set(
        invocations
          .filter(
            (entry) =>
              entry.args[1] === "sessions" && entry.args[2] === "status",
          )
          .map((entry) => entry.pid),
      );
      assert.equal(
        invocations.some(
          (entry) =>
            entry.event === "signal" &&
            probes.has(entry.pid) &&
            entry.target === before.pid &&
            entry.signal !== 0,
        ),
        false,
        "status probes must never signal the running service",
      );
      if (
        proofPath === "npm-direct" &&
        !invocations.some((entry) => entry.event === "terminalClosed")
      ) {
        assert.equal(
          service?.pid,
          before.pid,
          "the service must remain unchanged until the old terminal closes",
        );
        assert.equal(service?.serviceId, before.serviceId);
      }
      const rendered = frame();
      const ready = hasLiveReplacementDraft({
        invocations,
        frame: rendered,
        draft,
        sessionId: connected.sessionId,
        buildId: newBuild,
      });
      if (ready) liveReplacementFrame = rendered;
      return ready;
    });
    assert.ok(liveReplacementFrame);
    assert.ok(
      frames.some(({ frame }) => frame.includes(`Updated to ${newVersion}`)),
      "replacement window acknowledges the installed version",
    );
    after = await readRecord();
    await capture("reconnected-draft", liveReplacementFrame);
    process.env.FUNGI_BUNDLED_BUILD_ID = newBuild;
    const resumed = await createPrivateLocalServiceManager({
      directory: join(home, ".fungi/service"),
    }).connect({ invocationRoot: project, sessionId: connected.sessionId });
    try {
      assert.equal(resumed.agentId, connected.agentId);
      assert.equal(resumed.sessionId, connected.sessionId);
      assert.notEqual(resumed.session.address, originalAddress);
      assert.equal((await readRecord()).pid, after.pid);
      const latest = await resumed.session.read();
      assert.equal(
        latest.messages.length,
        0,
        "draft must never have been submitted",
      );
    } finally {
      await resumed.close();
    }
    await writeFile(
      join(work, "receipt.json"),
      JSON.stringify(
        {
          work,
          before,
          after,
          agentId: connected.agentId,
          sessionId: connected.sessionId,
          originalAddress,
          resumedDraft: draft,
          replacementTuiFooter: liveReplacementFrame.split("\n").at(-1).trim(),
          calls,
          receipts,
        },
        null,
        2,
      ),
    );
  }
  stopFrames();
  recordFrame();
  await writeFile(join(work, "frames.json"), JSON.stringify(frames, null, 2));
  const outageFrames = frames.filter((entry) => entry.outage);
  for (const [index, entry] of frames.entries()) {
    const status =
      entry.frame
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .at(-1)
        ?.trim() ?? "empty";
    console.log(
      `PTY FRAME ${proofPath} ${index}: ${status}; outage=${String(entry.outage)}`,
    );
  }
  console.log(
    `PTY ${proofPath}: ${frames.length} changed frames, ${outageFrames.length} outage frames; ${join(work, "frames.json")}`,
  );
  assert.equal(outageFrames.length, 0);
  console.log(`Installed update/restart/draft continuity PASS: ${work}`);
} finally {
  try {
    stopFrames?.();
    await writeFile(join(work, "frames.json"), JSON.stringify(frames, null, 2));
    await terminal?.close();
    await otherWindow?.close();
    stopOtherFrames?.();
    await otherSession?.close();
    await connected?.close();
    const current = await readRecord().catch((cause) => {
      if (cause instanceof Error && cause.code === "ENOENT") return undefined;
      throw cause;
    });
    if (current !== undefined) {
      const records = (await readFile(trace, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.ok(
        records.some(
          (entry) =>
            entry.pid === current.pid &&
            entry.args.includes("--internal-service"),
        ),
        "refuse cleanup of a PID not recorded by this proof",
      );
      await stopProofService(current.pid);
    }
  } finally {
    for (const key of Object.keys(process.env))
      if (!(key in savedEnvironment)) Reflect.deleteProperty(process.env, key);
    Object.assign(process.env, savedEnvironment);
    if (busyService !== undefined && busyService.exitCode === null) {
      await stopProofService(busyService.pid);
      await busyService.exited;
    }
    await isolated.cleanup();
  }
}

proofWork.pass();
