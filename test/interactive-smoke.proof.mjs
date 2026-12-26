// Interactive terminal proof: the real launcher in a real PTY, driven by
// keystrokes the way a person uses it. Frame tests render React trees; this
// proof types into a freshly opened pane and reads the emulated screen.
//
// Usage: bun test/interactive-smoke.proof.mjs [launcher] [--gauntlet]
//   --from-npm <version|latest>: gauntlet against a fresh npm installation.
//   --out <directory>: PNGs, text grids and report.json.
//   --scenario <name> --theme dark|light --size 120x40|80x24: focused rerun.
//   launcher: a packaged `dist/fungi.cjs`, or a `cli.js` run by this Bun.
//   Omitted: build this checkout's TUI and run its `dist/cli.js`.
// Run it under the bounded runner (`pnpm --dir apps/tui proof:interactive`).
// Each variant owns a temp HOME, a synthetic project and its own Local
// service; nothing reads or writes the real ~/.fungi or a user's pane.
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import { setTimeout, clearTimeout } from "node:timers";
import {
  session,
  signalGroup,
  keys as terminalKeys,
} from "./interactive-terminal.mjs";
import { z } from "zod";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import console from "node:console";
import process from "node:process";
import { serve, sleep, spawn } from "bun";

const { values: options, positionals } = parseArgs({
  args: process.argv.slice(2).filter((value) => value !== "--"),
  allowPositionals: true,
  options: {
    gauntlet: { type: "boolean" },
    "from-npm": { type: "string" },
    out: { type: "string" },
    scenario: { type: "string", multiple: true },
    theme: { type: "string" },
    size: { type: "string" },
  },
});
const columns = 120;
const rows = 36;
const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repository = resolve(packageRoot, "../..");
const pickerFooter = "↑↓ choose · Enter select";
const composerPlaceholder = "Ask anything";
const terminalPrompt = "smoke-terminal> ";
// Compare words across renderer wrapping; screenshots retain physical rows.
const normalizedText = (value) => value.replace(/\s+/gu, " ").trim();
const keys = {
  leader: "\x0b",
  enter: "\r",
  escape: "\x1b",
  backspace: "\x7f",
  up: "\x1b[A",
  down: "\x1b[B",
  interrupt: "\x03",
};

async function run(command, cwd, env, log, timeoutMs = 30_000) {
  const child = spawn(["setsid", ...command], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    signalGroup(child.pid, "SIGKILL");
  }, timeoutMs);
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new globalThis.Response(child.stdout).text(),
      new globalThis.Response(child.stderr).text(),
    ]);
    clearTimeout(deadline);
    if (log !== undefined) await writeFile(log, `${stdout}${stderr}`);
    if (timedOut)
      throw new Error(
        `${command.join(" ")} exceeded ${timeoutMs}ms; its process group was killed`,
      );
    if (code !== 0)
      throw new Error(
        `${command.join(" ")} failed (${code}):\n${stdout}${stderr}`,
      );
    return stdout;
  } finally {
    clearTimeout(deadline);
  }
}

/** A supplied launcher consumes prepared artifacts; the standalone command builds. */
async function launcherCommand() {
  const supplied = positionals[0];
  if (supplied !== undefined) {
    const path = resolve(supplied);
    return path.endsWith(".js")
      ? [process.execPath, "--config=/dev/null", "--no-env-file", path]
      : [path];
  }
  await run(
    [
      "pnpm",
      "turbo:run",
      "run",
      "build",
      "--filter=@fungi.computer/spore...",
      ...(options.gauntlet || options["from-npm"] !== undefined
        ? [
            "--filter=@fungi.computer/docs",
            "--filter=@fungi.computer/oyster...",
            "--filter=@fungi.computer/truffle",
            "--filter=@fungi.computer/trellis",
          ]
        : []),
    ],
    repository,
    undefined,
    undefined,
    20 * 60_000,
  );
  return [
    process.execPath,
    "--config=/dev/null",
    "--no-env-file",
    join(packageRoot, "dist/cli.js"),
  ];
}

/** A loopback stand-in for the Hub's Team App directory; no real account. */
function startFixtureHub(appDirectoryResponseSchema) {
  // Parsed by the same strict schema the Local client reads the Hub with, so
  // a contract change fails here by name instead of as a smoke regression.
  const directory = appDirectoryResponseSchema.parse({
    actorIsTeamOwner: false,
    roles: {},
    apps: [
      {
        address: { kind: "default", appId: "smoke-app" },
        appId: "smoke-app",
        displayName: "Smoke Fixture App",
        installationId: null,
        surfaceId: "default:smoke-app",
        releaseId: "release-smoke",
        override: null,
        authorityVersion: 1,
        enforcement: null,
        permission: null,
        handlers: [],
        roles: [],
        declaredCapabilities: [],
        commands: [],
        gills: [],
        availability: "available",
        surface: { stableRoute: "/ui" },
        surfacePath: "/apps/default/smoke-app/ui",
      },
    ],
  });
  const requests = [];
  let directoryReads = 0;
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (path !== "/api/teams/team_smoke/local/apps")
        return new globalThis.Response("not in the smoke fixture", {
          status: 404,
        });
      directoryReads += 1;
      // The first read fails, so a refused choice is exercised signed in.
      return directoryReads === 1
        ? new globalThis.Response("fixture outage", { status: 503 })
        : globalThis.Response.json(directory);
    },
  });
  return { server, requests, origin: `http://127.0.0.1:${server.port}` };
}

async function prepareVariant(root, variant, hubOrigin) {
  const home = join(root, "home");
  const runtime = join(root, "runtime");
  const project = join(root, "synthetic");
  await mkdir(join(home, ".fungi"), { recursive: true, mode: 0o700 });
  await mkdir(runtime, { mode: 0o700 });
  await chmod(runtime, 0o700);
  await mkdir(project, { mode: 0o700 });
  await writeFile(join(project, "README.md"), "Synthetic smoke project.\n");
  // Observe the real shell without depending on removed pane status chrome.
  await writeFile(
    join(home, ".profile"),
    `PS1='${terminalPrompt}'; export PS1\n`,
    { mode: 0o600 },
  );
  // A person who already finished onboarding, as on an installed machine.
  await writeFile(
    join(home, ".fungi/onboarding.json"),
    `${JSON.stringify({ version: 1, door: "later" })}\n`,
    { mode: 0o600 },
  );
  if (variant === "signed-in") {
    const directory = join(home, ".config/fungi");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const credentials = join(directory, "credentials.json");
    await writeFile(
      credentials,
      JSON.stringify({
        fungi: {
          type: "oauth",
          access: "smoke-fixture-access",
          refresh: "smoke-fixture-refresh",
          expires: Date.now() + 60 * 60 * 1000,
          issuer: hubOrigin,
          team: {
            teamId: "team_smoke",
            handle: "smoke",
            name: "Smoke Team",
          },
          teamCount: 1,
        },
      }),
      { mode: 0o600 },
    );
    await chmod(credentials, 0o600);
  }
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    XDG_RUNTIME_DIR: runtime,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    SHELL: "/bin/sh",
    LANG: "C.UTF-8",
  };
  return { home, project, env };
}

function occurrences(text, needle) {
  return text.split(needle).length - 1;
}

/** Rows of the open choice picker, located by its footer column. */
function pickerRows(lines) {
  const footer = lines.findIndex((line) => line.includes(pickerFooter));
  if (footer < 0) return undefined;
  const column = lines[footer].indexOf(pickerFooter);
  const choices = [];
  for (let index = footer - 1; index >= 0; index -= 1) {
    const cell = lines[index].slice(column);
    if (cell.trim() === "") continue;
    if (cell.trim() === "/ type to filter") continue;
    const match = /^(?:[1-9] | {2})(▶ | {2})(\S.*?)(?: {2,}|$)/u.exec(cell);
    if (match === null) {
      return { title: cell.trim(), choices: choices.reverse() };
    }
    choices.push({ name: match[2].trim(), selected: match[1] === "▶ " });
  }
  return { title: "", choices: choices.reverse() };
}

async function runVariant(command, variant, appDirectoryResponseSchema) {
  const root = await mkdtemp(
    join(repository, `.botanical/fungi-interactive-${variant}-`),
  );
  const hub =
    variant === "signed-in"
      ? startFixtureHub(appDirectoryResponseSchema)
      : undefined;
  const { project, env } = await prepareVariant(root, variant, hub?.origin);
  const screen = session({
    command: ["setsid", "-c", ...command],
    cwd: project,
    env,
    cols: columns,
    rows,
    theme: "dark",
    outDir: join(root, "shots"),
  });
  const results = [];
  const child = screen.child;
  const exited = screen.exited;
  const type = (input) => screen.type(input);
  const waitFor = (predicate, timeout = 5000) =>
    screen.waitFor(predicate, timeout);
  const expect = async (predicate, message, timeout) => {
    if (!(await waitFor(predicate, timeout)))
      throw new Error(`${message}\n${screen.text()}`);
  };
  const leaderShown = (text) =>
    text.includes("Close pane") &&
    text.includes("All commands") &&
    !text.includes(pickerFooter);
  /** Ctrl K then a key; true once the nonmodal hints gave way to its action. */
  const leader = async (key) => {
    await type(keys.leader);
    await expect(leaderShown, "Ctrl K did not show the which-key hints");
    await type(key);
    return waitFor((text, lines) => !leaderShown(text, lines), 1_500);
  };
  /** Move the highlight onto a choice, confirm it is there, then Enter. */
  const choose = async (name) => {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const picker = pickerRows(screen.lines());
      const target =
        picker?.choices.findIndex((row) => row.name === name) ?? -1;
      const current = picker?.choices.findIndex((row) => row.selected) ?? -1;
      if (target < 0 || current < 0)
        throw new Error(`The open picker has no choice "${name}"`);
      if (target === current) {
        await type(keys.enter);
        return;
      }
      const move = target > current ? keys.down : keys.up;
      for (let index = 0; index < Math.abs(target - current); index += 1)
        await type(move);
      await sleep(150);
    }
    throw new Error(`The picker highlight never reached "${name}"`);
  };

  const erase = async (count) => {
    for (let index = 0; index < count; index += 1) await type(keys.backspace);
  };
  const slashMenuShown = (text) =>
    /\/help\s+Help and first steps/u.test(normalizedText(text));
  const assertSlashMenu = async () => {
    await type("/");
    const shown = await waitFor(slashMenuShown, 3_000);
    const frame = screen.text();
    await erase(1);
    if (!shown)
      throw new Error(
        `Typing "/" in the conversation did not open the slash menu:\n${frame}`,
      );
  };
  const closeQuestion = "Close local shell and terminate its jobs?";
  /** An idle shell closes at once: no termination question. */
  const closeFocusedTerminal = async () => {
    await leader("x");
    const closed = await waitFor(
      (text) => !text.includes(terminalPrompt),
      3_000,
    );
    if (screen.text().includes(closeQuestion)) {
      await choose("Terminate and close");
      throw new Error(
        `Ctrl K x on an idle terminal asked "${closeQuestion}" instead of closing at once`,
      );
    }
    if (!closed)
      throw new Error("Ctrl K x on an idle terminal did not close it");
  };
  const terminalOpen = (text) => text.includes(terminalPrompt);
  /** The shell runs the command; the conversation composer never sees it. */
  const assertTerminalTakesTyping = async (sum) => {
    const typed = `echo smoke-$((40+${String(sum - 40)}))`;
    await type(`${typed}${keys.enter}`);
    const echoed = await waitFor(
      (text) => text.includes(`smoke-${String(sum)}`),
      5_000,
    );
    const text = screen.text();
    if (occurrences(text, typed) > 1 || !text.includes(composerPlaceholder))
      throw new Error(
        "Keys typed into the terminal also reached the conversation composer",
      );
    if (!echoed)
      throw new Error(
        `The terminal never showed "smoke-${String(sum)}" after echo + Enter: it takes no typing`,
      );
  };
  const step = async (name, body) => {
    try {
      await body();
      results.push({ variant, name, ok: true });
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      results.push({ variant, name, ok: false, reason, screen: screen.text() });
      // Leave any open picker, then continue so one red run names every break.
      for (let index = 0; index < 3; index += 1) {
        if (pickerRows(screen.lines()) === undefined) break;
        await type(keys.escape);
      }
    }
  };

  const expected = [
    "Local terminal",
    "New conversation",
    "Resume conversation",
    "Doctor",
    "Status",
    "Board",
    ...(variant === "signed-in" ? ["Apps"] : []),
  ];
  const pickerOpen = (_text, lines) => {
    const picker = pickerRows(lines);
    return picker !== undefined && picker.title !== "Panes";
  };
  /** Ctrl K o: the one Open pane picker. */
  const openPicker = async () => {
    if (!(await leader("o")))
      throw new Error("Ctrl K o did not open a pane picker");
    await expect(pickerOpen, "No pane picker opened");
  };
  const openChoice = async (name) => {
    await openPicker();
    await choose(name);
  };

  try {
    const bootDeadline = Date.now() + 60_000;
    await expect(
      (text) => text.includes(composerPlaceholder),
      "The conversation composer never rendered",
      Math.max(0, bootDeadline - Date.now()),
    );

    await step('(a) "/" opens the slash menu', assertSlashMenu);

    await step(
      "(b) an unmatched leader key leaves the composer focused and unchanged",
      async () => {
        const draft = "leader-discard-draft";
        await type(draft);
        await expect(
          (text) => text.includes(draft),
          "Draft did not reach the composer",
        );
        // z is the real Zoom binding; q is unbound in this shipped shell.
        // The decoded-key fixture separately proves an unmatched Ctrl-K,z.
        await type(keys.leader);
        await type("q");
        await type("!");
        await expect(
          (text) => text.includes(`${draft}!`),
          "The unmatched follow-up changed the draft or stole composer focus",
        );
        if (screen.text().includes(`${draft}q`))
          throw new Error("The unmatched leader key reached the composer");
        await erase(draft.length + 1);
        await expect(
          (text) => text.includes(composerPlaceholder),
          "The composer did not remain editable after discarding the follow-up",
        );
      },
    );

    let listed = [];
    await step(
      `(c) Ctrl K o lists exactly: ${expected.join(", ")}`,
      async () => {
        if (!(await leader("o"))) {
          await type(keys.escape);
          throw new Error(
            "Ctrl K o is not a pane key; the Panes keys stayed open",
          );
        }
        await expect(pickerOpen, "Ctrl K o showed no pane picker");
        const picker = pickerRows(screen.lines());
        await type(keys.escape);
        const names = picker?.choices.map((row) => row.name) ?? [];
        const missing = expected.filter((name) => !names.includes(name));
        const extra = names.filter((name) => !expected.includes(name));
        if (missing.length > 0 || extra.length > 0)
          throw new Error(
            `Picker listed [${names.join(", ")}]; missing [${missing.join(", ")}], unexpected [${extra.join(", ")}]`,
          );
      },
    );

    await step("(c) read every choice the pane picker shows", async () => {
      await openPicker();
      listed = pickerRows(screen.lines())?.choices.map((row) => row.name) ?? [];
      if (listed.length === 0)
        throw new Error("The open pane picker listed no choices");
      await type(keys.escape);
      // A failing App read goes first: that is how Levi's install broke.
      listed.sort(
        (left, right) => Number(right === "Apps") - Number(left === "Apps"),
      );
    });

    for (const name of listed) {
      if (name === "Apps") {
        const reason =
          variant === "signed-in"
            ? "App directory refused with HTTP 503"
            : "Sign in to Fungi";
        await step(
          `(c) Apps: a refused choice shows "${reason}" until Escape dismisses it`,
          async () => {
            await openChoice("Apps");
            await expect(
              (text) => text.includes(reason),
              `Choosing Apps showed no "${reason}" notice: a silent no-op`,
            );
            // Attention survives ordinary keys; Escape dismisses only the toast.
            await type(keys.down);
            if (!screen.text().includes(reason))
              throw new Error("An ordinary key dismissed the attention toast");
            await type(keys.escape);
            await expect(
              (text) => !text.includes(reason),
              "The refused-choice notice stayed after Escape",
              2_000,
            );
          },
        );
        await step(
          '(c) Apps: after the refused choice, "/" opens the slash menu',
          assertSlashMenu,
        );
        if (variant === "signed-in")
          await step("(c) Apps: the Team's App list opens", async () => {
            await openChoice("Apps");
            await expect(
              (text) => text.includes("Smoke Fixture App"),
              "Choosing Apps did not list the fixture Team's App",
            );
            await type(keys.escape);
          });
      } else if (name === "Local terminal") {
        await step(
          "(c) Local terminal: opens a shell that takes typing",
          async () => {
            await openChoice("Local terminal");
            await expect(
              terminalOpen,
              "Choosing Local terminal opened no terminal pane",
            );
            await assertTerminalTakesTyping(43);
            await closeFocusedTerminal();
          },
        );
      } else if (name === "New conversation") {
        await step(
          "(c) New conversation: a focused second pane alone takes typing",
          async () => {
            await openChoice("New conversation");
            await expect(
              (text) => occurrences(text, composerPlaceholder) === 2,
              "Choosing New conversation did not open a second conversation pane",
            );
            const marker = "smoke-second-pane";
            await type(marker);
            await waitFor((text) => text.includes(marker), 3_000);
            const row = screen.lines().find((line) => line.includes(marker));
            const text = screen.text();
            await erase(marker.length);
            if (
              row === undefined ||
              occurrences(text, marker) !== 1 ||
              occurrences(text, composerPlaceholder) !== 1 ||
              row.indexOf(marker) < columns / 3
            )
              throw new Error(
                "Typing after New conversation did not land only in the new, focused pane",
              );
            await leader("x");
            await expect(
              (now) =>
                occurrences(now, composerPlaceholder) === 1 &&
                pickerRows(screen.lines()) === undefined,
              "Ctrl K x did not close the second conversation pane",
            );
          },
        );
      } else if (["Doctor", "Status", "Board"].includes(name)) {
        await step(
          `(c) ${name}: runs the installed CLI in an owned pane`,
          async () => {
            await openChoice(name);
            if (name === "Board") {
              await expect(
                (text) => text.includes("Nothing needs you"),
                "Board did not render the project's work",
                30000,
              );
              await leader("l");
              await leader("x");
              await expect(
                (text) =>
                  text.includes(closeQuestion) ||
                  !text.includes("Nothing needs you"),
                "Closing Board neither closed its pane nor asked about running jobs",
              );
              if (screen.text().includes(closeQuestion))
                await choose("Terminate and close");
              await expect(
                (text) => !text.includes("Nothing needs you"),
                "Board remained open after accepting close",
              );
            } else {
              await expect(
                (text) => text.includes(`${name} exited (`),
                `${name} never finished its CLI command`,
                30000,
              );
              await leader("l");
              await leader("x");
            }
            await expect(
              (text) =>
                !text.includes(`${name} exited (`) &&
                text.includes(composerPlaceholder),
              `${name} pane did not close back to the conversation`,
            );
          },
        );
      } else {
        await step(
          `(c) ${name}: opens something, not a silent no-op`,
          async () => {
            const before = screen.text();
            await openChoice(name);
            await expect(
              (text) =>
                text !== before &&
                pickerRows(screen.lines())?.title !== "Open pane",
              `Choosing ${name} changed nothing on screen`,
            );
            for (let index = 0; index < 3; index += 1) {
              if (pickerRows(screen.lines()) === undefined) break;
              await type(keys.escape);
            }
          },
        );
      }
    }

    await step(
      "(b) Ctrl K o then Enter opens the listed Local terminal",
      async () => {
        const before = occurrences(screen.text(), terminalPrompt);
        await openChoice("Local terminal");
        await expect(
          (text) => occurrences(text, terminalPrompt) > before,
          "Choosing Local terminal from Ctrl K o did not open a terminal pane",
        );
      },
    );

    await step(
      "(b) echo in the terminal shows its output; keys stay out of the composer",
      () => assertTerminalTakesTyping(42),
    );

    await step(
      "(d) Ctrl K x closes the terminal; typing reaches the conversation again",
      async () => {
        if (terminalOpen(screen.text())) await closeFocusedTerminal();
        const marker = "smoke-after-close";
        await type(marker);
        const typed = await waitFor(
          (_text, lines) => lines.some((line) => line.includes(`› ${marker}`)),
          3_000,
        );
        await erase(marker.length);
        if (!typed)
          throw new Error(
            "After closing the terminal, typing did not reach the conversation composer",
          );
      },
    );

    await step(
      "(d) a terminal with a running job asks before Ctrl K x terminates it",
      async () => {
        const before = occurrences(screen.text(), terminalPrompt);
        await openChoice("Local terminal");
        await expect(
          (text) => occurrences(text, terminalPrompt) > before,
          "Ctrl K o did not open a Local terminal pane",
        );
        await type(`sleep 30 &${keys.enter}`);
        await sleep(500);
        await leader("x");
        await expect(
          (text) => text.includes(closeQuestion),
          `Ctrl K x with a running job did not ask "${closeQuestion}"`,
        );
        await choose("Keep local shell open");
        await expect(
          (text) => !text.includes(closeQuestion) && terminalOpen(text),
          "Keep local shell open did not keep the terminal",
        );
        await leader("x");
        await expect(
          (text) => text.includes(closeQuestion),
          "The second Ctrl K x with a running job did not ask again",
        );
        await choose("Terminate and close");
        await expect(
          (text) => !text.includes(terminalPrompt),
          "The terminal pane is still shown after Terminate and close",
        );
      },
    );

    await step(
      '(a) "/" still opens the slash menu at the end',
      assertSlashMenu,
    );
  } finally {
    // Quit the TUI, then stop this variant's own Local service.
    await type(keys.interrupt);
    await Promise.race([child.exited, sleep(1_500)]);
    if (!exited()) {
      await type(keys.interrupt);
      await Promise.race([child.exited, sleep(1_500)]);
    }
    await screen.kill();
    const stop = spawn([...command, "stop"], {
      cwd: project,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stopCode = await stop.exited;
    if (stopCode !== 0)
      results.push({
        variant,
        name: "own Local service stops",
        ok: false,
        reason: `stop exited ${String(stopCode)}: ${await new globalThis.Response(stop.stderr).text()}`,
      });
    if (hub !== undefined) {
      await hub.server.stop(true);
      const unexpected = hub.requests.filter(
        (line) => !line.endsWith("/api/teams/team_smoke/local/apps"),
      );
      if (unexpected.length > 0)
        console.log(
          `[${variant}] fixture Hub also saw: ${unexpected.join(", ")}`,
        );
    }
    await rm(root, { recursive: true, force: true });
  }
  return results;
}

const stepSchema = z.union([
  z.tuple([z.literal("wait"), z.number().nonnegative()]),
  z.tuple([z.literal("type"), z.string(), z.number().optional()]),
  z.tuple([z.literal("raw"), z.string(), z.number().optional()]),
  z.tuple([
    z.literal("key"),
    z.enum(Object.keys(terminalKeys)),
    z.number().int().positive().optional(),
  ]),
  z.tuple([z.literal("waitFor"), z.string(), z.number().optional()]),
  z.tuple([
    z.literal("count"),
    z.string().min(1),
    z.number().int().nonnegative(),
  ]),
  z.tuple([z.literal("choose"), z.string()]),
  z.tuple([z.literal("restart"), z.array(z.string())]),
  z.tuple([z.literal("waitForAbsent"), z.string(), z.number().optional()]),
  z.tuple([z.literal("exists"), z.string()]),
  z.tuple([z.literal("stop")]),
  z.tuple([z.literal("hangup")]),
  z.tuple([z.literal("signal"), z.enum(["SIGTERM", "SIGHUP", "SIGINT"])]),
  z.tuple([z.literal("shot"), z.string().regex(/^[a-z0-9-]+$/u)]),
  z.tuple([
    z.literal("resize"),
    z.number().int().positive(),
    z.number().int().positive(),
  ]),
  z.tuple([
    z.literal("expectExit"),
    z.number().optional(),
    z.enum(["SIGHUP", "setup-cancelled", "empty-history"]).optional(),
  ]),
]);
const scenariosSchema = z
  .array(
    z.strictObject({
      name: z.string(),
      args: z.array(z.string()).optional(),
      model: z.boolean().optional(),
      setup: z.boolean().optional(),
      runtime: z.literal("public").optional(),
      program: z.enum(["oyster-notice", "oauth-cancel"]).optional(),
      steps: z.array(stepSchema).min(1),
    }),
  )
  .min(1);

async function runGauntlet() {
  const out = resolve(options.out ?? join(repository, ".botanical/ftux"));
  await mkdir(out, { recursive: true });
  const results = [];
  const captures = [];
  let installRoot;
  let command;
  let sourceHead;
  let sourceDirty;
  let version;
  try {
    sourceHead = (await run(["git", "rev-parse", "HEAD"], repository)).trim();
    sourceDirty =
      (await run(["git", "status", "--porcelain"], repository)).trim() !== "";
    // Build the maintained runtime fixture even when the client comes from npm.
    command = await launcherCommand();
    if (options["from-npm"] !== undefined) {
      installRoot = await mkdtemp(join(repository, ".botanical/ftux-install-"));
      const { project, env } = await prepareVariant(installRoot, "signed-out");
      const prefix = join(installRoot, "prefix");
      const started = Date.now();
      await run(
        [
          "npm",
          "install",
          "--global",
          "--prefix",
          prefix,
          "--cache",
          join(installRoot, "npm-cache"),
          `@fungi.computer/spore@${options["from-npm"]}`,
        ],
        project,
        env,
        join(out, "install.txt"),
        180_000,
      );
      const installLog = await readFile(join(out, "install.txt"), "utf8");
      assert.equal(
        installLog.includes("npm warn install-scripts"),
        false,
        installLog,
      );
      results.push({
        name: "npm install without blocked-script warnings",
        ok: true,
        ms: Date.now() - started,
      });
      const workerdStarted = Date.now();
      const workerd = await run(
        [
          "node",
          fileURLToPath(
            new URL("./interactive-workerd.fixture.mjs", import.meta.url),
          ),
          join(prefix, "lib/node_modules/@fungi.computer/spore/package.json"),
        ],
        project,
        env,
      );
      results.push({
        name: "installed workerd without postinstall",
        ok: workerd.includes("workerd"),
        output: workerd.trim(),
        ms: Date.now() - workerdStarted,
      });
      command = [join(prefix, "bin/fungi")];
    }
    const cliRoot = await mkdtemp(join(repository, ".botanical/ftux-cli-"));
    const cli = await prepareVariant(cliRoot, "signed-out");
    try {
      for (const args of [
        ["--help"],
        ["--version"],
        ["doctor"],
        ["board"],
        ["sessions", "list"],
      ]) {
        const started = Date.now();
        try {
          const output = await run(
            [...command, ...args],
            cli.project,
            cli.env,
            join(out, `cli-${args.join("-").replaceAll("--", "")}.txt`),
          );
          if (args[0] === "--version") version = output.trim();
          results.push({
            name: `CLI ${args.join(" ")}`,
            ok: true,
            ms: Date.now() - started,
          });
        } catch (cause) {
          results.push({
            name: `CLI ${args.join(" ")}`,
            ok: false,
            reason: cause.message,
          });
        }
      }
      const pipeStarted = Date.now();
      try {
        const piped = spawn([...command, "sessions", "list"], {
          cwd: cli.project,
          env: cli.env,
          stdout: "pipe",
          stderr: "pipe",
        });
        await piped.stdout.cancel();
        const [code, error] = await Promise.all([
          piped.exited,
          new globalThis.Response(piped.stderr).text(),
        ]);
        if (code !== 0 || error !== "")
          throw new Error(`Closed stdout exited ${code}: ${error}`);
        results.push({
          name: "CLI closed stdout (sessions list)",
          ok: true,
          ms: Date.now() - pipeStarted,
        });
      } catch (cause) {
        results.push({
          name: "CLI closed stdout (sessions list)",
          ok: false,
          reason: cause.message,
        });
      }
    } finally {
      await run([...command, "stop"], cli.project, cli.env);
      await rm(cliRoot, { recursive: true, force: true });
    }
    const recipesStarted = Date.now();
    await run(
      ["pnpm", "--dir", "apps/docs", "run", "test:agents"],
      repository,
      undefined,
      join(out, "docs-recipes.txt"),
      120_000,
    );
    results.push({
      name: "built docs recipe assertions",
      ok: true,
      ms: Date.now() - recipesStarted,
    });
    if (options.scenario === undefined) {
      const { appDirectoryResponseSchema } =
        await import("@fungi.computer/nacre/app-directory");
      for (const variant of ["signed-out", "signed-in"]) {
        try {
          results.push(
            ...(await runVariant(command, variant, appDirectoryResponseSchema)),
          );
        } catch (cause) {
          results.push({
            name: "pane smoke",
            variant,
            ok: false,
            reason: cause.message,
          });
        }
      }
    }
    const scenarios = scenariosSchema.parse(
      JSON.parse(
        await readFile(
          new URL("./interactive-scenarios.json", import.meta.url),
          "utf8",
        ),
      ),
    );
    const selected =
      options.scenario === undefined
        ? scenarios
        : scenarios.filter((scenario) =>
            options.scenario.includes(scenario.name),
          );
    if (
      selected.length === 0 ||
      options.scenario?.some(
        (name) => !scenarios.some((scenario) => scenario.name === name),
      )
    )
      throw new Error("Unknown or empty scenario selection");
    const themes =
      options.theme === undefined
        ? ["dark", "light"]
        : [z.enum(["dark", "light"]).parse(options.theme)];
    const sizes =
      options.size === undefined
        ? [
            [120, 40],
            [80, 24],
          ]
        : [
            z
              .enum(["120x40", "80x24"])
              .parse(options.size)
              .split("x")
              .map(Number),
          ];
    const capture = async (terminal, name) => {
      await terminal.shot(name);
      const png = join(out, `${name}.png`);
      // Playwright is owned by the repository as a development tool.
      const screenshot = () =>
        run(
          [
            "pnpm",
            "exec",
            "playwright",
            "screenshot",
            "--browser",
            "chromium",
            "--viewport-size",
            `${Math.round(terminal.emu.cols * 9.03) + 20},${terminal.emu.rows * 19 + 20}`,
            "--wait-for-selector",
            ".t",
            "--timeout",
            "15000",
            pathToFileURL(join(out, `${name}.html`)).href,
            png,
          ],
          repository,
        );
      try {
        await screenshot();
      } catch (cause) {
        // Chromium now and then refuses one capture of a page that has loaded.
        if (
          !cause.message.includes(
            "Protocol error (Page.captureScreenshot): Unable to capture screenshot",
          )
        )
          throw cause;
        console.log(`Chromium could not capture ${name}; retrying once`);
        await screenshot();
      }
      captures.push(png);
      return png;
    };
    for (const theme of themes)
      for (const [cols, height] of sizes)
        for (const scenario of selected) {
          const root = await mkdtemp(join(repository, ".botanical/ftux-case-"));
          const { home, project, env } = await prepareVariant(
            root,
            "signed-out",
          );
          env.TMPDIR = root;
          if (scenario.setup) await rm(join(home, ".fungi/onboarding.json"));
          if (scenario.runtime === "public")
            await chmod(env.XDG_RUNTIME_DIR, 0o755);
          const tag = `${theme}-${cols}x${height}`;
          let fixture;
          let terminal;
          let activeStep;
          const started = Date.now();
          try {
            if (["approval", "builtin-panes"].includes(scenario.name))
              await run(["git", "init", "--quiet"], project, env);
            if (scenario.model) {
              await mkdir(join(home, ".fungi/service"), {
                recursive: true,
                mode: 0o700,
              });
              const credentials = join(home, ".config/fungi");
              await mkdir(credentials, { recursive: true, mode: 0o700 });
              await writeFile(
                join(credentials, "credentials.json"),
                JSON.stringify({
                  openai: { type: "api_key", key: "sk-ftux" },
                }),
                { mode: 0o600 },
              );
              const version = z
                .string()
                .parse(
                  JSON.parse(
                    await run(
                      [...command, "--internal-build-id"],
                      project,
                      env,
                    ),
                  ),
                );
              const fixtureEnv = { ...env };
              if (version !== "source")
                fixtureEnv.FUNGI_BUNDLED_BUILD_ID = version;
              fixture = spawn(
                [
                  process.execPath,
                  "--config=/dev/null",
                  "--no-env-file",
                  fileURLToPath(
                    new URL("./interactive-model.fixture.mjs", import.meta.url),
                  ),
                  join(home, ".fungi/service"),
                  scenario.name,
                ],
                {
                  cwd: project,
                  env: fixtureEnv,
                  stdout: "ignore",
                  stderr: "pipe",
                },
              );
              let ready = false;
              for (let attempt = 0; attempt < 300; attempt += 1) {
                try {
                  await access(join(home, ".fungi/service/service.json"));
                  ready = true;
                  break;
                } catch (cause) {
                  if (cause.code !== "ENOENT") throw cause;
                }
                if (fixture.exitCode !== null)
                  throw new Error(
                    `Model fixture exited ${fixture.exitCode}: ${await new globalThis.Response(fixture.stderr).text()}`,
                  );
                await sleep(100);
              }
              if (!ready)
                throw new Error(
                  "Model fixture did not publish its service within 30 seconds",
                );
            }
            const caseCommand =
              scenario.program === "oyster-notice"
                ? [
                    "node",
                    fileURLToPath(
                      new URL(
                        "../../../packages/oyster/test/standalone/terminal-notice.fixture.mjs",
                        import.meta.url,
                      ),
                    ),
                  ]
                : scenario.program !== undefined
                  ? [
                      process.execPath,
                      "--config=/dev/null",
                      "--no-env-file",
                      fileURLToPath(
                        new URL("./oauth-cancel.fixture.mjs", import.meta.url),
                      ),
                    ]
                  : command;
            const openTerminal = (args = scenario.args ?? []) =>
              session({
                command: ["setsid", "-c", ...caseCommand, ...args],
                cwd: project,
                env,
                cols,
                rows: height,
                theme,
                outDir: out,
              });
            terminal = openTerminal();
            for (const [op, ...args] of scenario.steps) {
              const stepStarted = Date.now();
              activeStep = [op, ...args];
              let png;
              if (op === "restart") {
                await terminal.kill();
                terminal = openTerminal(args[0]);
              } else if (op === "hangup") {
                terminal.term.close();
              } else if (op === "signal") {
                terminal.child.kill(args[0]);
              } else if (op === "stop") {
                await run([...command, "stop"], project, env);
              } else if (op === "wait") await sleep(args[0]);
              else if (op === "type") await terminal.typeText(args[0], args[1]);
              else if (op === "raw") await terminal.type(args[0], args[1]);
              else if (op === "key")
                for (let i = 0; i < (args[1] ?? 1); i += 1)
                  await terminal.type(terminalKeys[args[0]]);
              else if (op === "choose") {
                const choices = terminal.lines().flatMap((line) => {
                  const match = /^\s*([1-9])(\.|\s)\s*(.*)$/u.exec(line);
                  if (match === null) return [];
                  const label = match[3].replace(/^[▶● ]+/u, "").trimEnd();
                  return label === args[0] ||
                    label.startsWith(`${args[0]}  `) ||
                    label === `${args[0]} (recommended)`
                    ? [{ key: match[1], confirm: match[2] === "." }]
                    : [];
                });
                if (choices.length !== 1)
                  throw new Error(
                    `Expected one visible choice named ${args[0]}, found ${choices.length}`,
                  );
                await terminal.type(choices[0].key);
                // Decision numbers highlight; picker numbers select immediately.
                if (choices[0].confirm) await terminal.type(terminalKeys.enter);
              } else if (op === "resize")
                await terminal.resize(args[0], args[1]);
              else if (op === "exists") await access(join(project, args[0]));
              else if (op === "waitForAbsent") {
                if (
                  !(await terminal.waitFor(
                    (text) =>
                      !normalizedText(text).includes(normalizedText(args[0])),
                    args[1] ?? 15000,
                  ))
                )
                  throw new Error(
                    `Timed out waiting for ${JSON.stringify(args[0])} to clear`,
                  );
              } else if (op === "waitFor") {
                if (
                  !(await terminal.waitFor(
                    (text) =>
                      normalizedText(text).includes(normalizedText(args[0])),
                    args[1] ?? 15000,
                  ))
                )
                  throw new Error(
                    `Timed out waiting for ${JSON.stringify(args[0])}`,
                  );
              } else if (op === "count") {
                const actual = occurrences(
                  normalizedText(terminal.text()),
                  normalizedText(args[0]),
                );
                if (actual !== args[1])
                  throw new Error(
                    `Expected ${String(args[1])} visible occurrences of ${JSON.stringify(args[0])}; got ${String(actual)}`,
                  );
              } else if (op === "expectExit") {
                await Promise.race([
                  terminal.child.exited,
                  sleep(args[0] ?? 5000),
                ]);
                await terminal.flush();
                const expectedCause =
                  args[1] === "setup-cancelled"
                    ? "Setup not finished. Run fungi to continue."
                    : args[1] === "empty-history"
                      ? "No saved conversations in"
                      : undefined;
                const statusMatches =
                  expectedCause === undefined
                    ? terminal.child.exitCode === 0 ||
                      (args[1] === "SIGHUP" &&
                        terminal.child.signalCode === "SIGHUP")
                    : terminal.child.exitCode === 0 &&
                      normalizedText(terminal.text()).split(
                        normalizedText(expectedCause),
                      ).length === 2;
                if (!terminal.exited() || !statusMatches)
                  throw new Error(
                    `Expected the declared exit; got ${terminal.child.exitCode}/${terminal.child.signalCode}`,
                  );
                if (
                  scenario.name === "terminal-hangup" ||
                  scenario.name === "launcher-term" ||
                  scenario.name === "empty-history" ||
                  scenario.name === "draft-history"
                ) {
                  const deadline = Date.now() + 1500;
                  while (terminal.groupAlive() && Date.now() < deadline)
                    await sleep(50);
                  if (terminal.groupAlive())
                    throw new Error(
                      "Launcher exited but its terminal process group is still running",
                    );
                }
              } else if (op === "shot") {
                png = await capture(terminal, `${args[0]}-${tag}`);
              }
              results.push({
                name: scenario.name,
                program: scenario.program ?? "fungi",
                tag,
                step: activeStep,
                capture: png,
                ok: true,
                ms: Date.now() - stepStarted,
              });
            }
            if (
              scenario.name === "inventory" &&
              !captures.some((path) =>
                path.endsWith(`inv-agent-reply-${tag}.png`),
              )
            )
              throw new Error("Inventory never captured an Agent reply");
            results.push({
              name: scenario.name,
              program: scenario.program ?? "fungi",
              tag,
              ok: true,
              ms: Date.now() - started,
            });
          } catch (cause) {
            const png =
              terminal === undefined
                ? undefined
                : await capture(terminal, `failure-${scenario.name}-${tag}`);
            results.push({
              name: scenario.name,
              program: scenario.program ?? "fungi",
              tag,
              step: activeStep,
              capture: png,
              ms: Date.now() - started,
              ok: false,
              reason: cause instanceof Error ? cause.message : String(cause),
            });
          } finally {
            if (terminal !== undefined) await terminal.kill();
            if (scenario.runtime === "public")
              await chmod(env.XDG_RUNTIME_DIR, 0o700);
            try {
              await run([...command, "stop"], project, env);
            } finally {
              if (fixture !== undefined) {
                if (fixture.exitCode === null) fixture.kill("SIGTERM");
                await Promise.race([fixture.exited, sleep(5000)]);
                if (fixture.exitCode === null) fixture.kill("SIGKILL");
                await fixture.exited;
              }
              await rm(root, { recursive: true, force: true });
            }
          }
        }
  } catch (cause) {
    results.push({
      name: "gauntlet",
      ok: false,
      reason: cause instanceof Error ? cause.message : String(cause),
    });
  } finally {
    if (installRoot !== undefined)
      await rm(installRoot, { recursive: true, force: true });
    const ok = results.length > 0 && results.every((result) => result.ok);
    await writeFile(
      join(out, "report.json"),
      `${JSON.stringify({ schemaVersion: 1, sourceHead, sourceDirty, version, npmRequested: options["from-npm"] ?? null, ok, inference: "faux", visualReview: "required", command, captures, results }, null, 2)}\n`,
    );
    console.log(
      `TUI gauntlet ${ok ? "PASS" : "FAIL"}: ${captures.length} PNGs; ${join(out, "report.json")}`,
    );
    for (const result of results.filter((result) => !result.ok))
      console.error(`${result.name} ${result.tag ?? ""}: ${result.reason}`);
    process.exitCode = ok ? 0 : 1;
  }
}

if (options.gauntlet || options["from-npm"] !== undefined) {
  await runGauntlet();
} else {
  const command = await launcherCommand();
  // Imported after the build: a fresh checkout has no Oyster dist before it.
  const { appDirectoryResponseSchema } =
    await import("@fungi.computer/nacre/app-directory");
  const results = [
    ...(await runVariant(command, "signed-out", appDirectoryResponseSchema)),
    ...(await runVariant(command, "signed-in", appDirectoryResponseSchema)),
  ];
  for (const result of results)
    console.log(
      `${result.ok ? "PASS" : "FAIL"} [${result.variant}] ${result.name}${result.ok ? "" : ` — ${result.reason}`}`,
    );
  const failures = results.filter((result) => !result.ok);
  for (const failure of failures)
    if (failure.screen !== undefined)
      console.log(
        `\n--- screen at FAIL [${failure.variant}] ${failure.name}\n${failure.screen.replace(/\s+$/gmu, "")}`,
      );
  console.log(
    `TUI interactive smoke ${failures.length === 0 ? "PASS" : "FAIL"}: ${String(results.length - failures.length)}/${String(results.length)} (${command.join(" ")}; temp HOME, own Local service, no real account)`,
  );
  process.exitCode = failures.length === 0 ? 0 : 1;
}
