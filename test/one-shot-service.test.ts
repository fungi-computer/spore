import { expect, test } from "bun:test";
import { spawn } from "bun";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hangLimitMs } from "../../../tooling/repository/scripts/test-limits.mjs";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";

const cli = join(import.meta.dir, "../src/cli.tsx");
const fixture = join(import.meta.dir, "one-shot-service.fixture.mjs");

function startCli(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  return spawn(
    [process.execPath, "--config=/dev/null", "--no-env-file", cli, ...args],
    {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
}

/** Poll a real process's effect; nothing in the test can be told about it. */
async function until(what: string, holds: () => Promise<boolean>) {
  const deadline = Date.now() + hangLimitMs / 2;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await delay(50);
  }
}

type Fungi = (
  ...args: string[]
) => Promise<{ stdout: string; stderr: string; code: number }>;

/** The real CLI against a real service whose model gives the named replies. */
async function withService(
  replies: string,
  body: (fungi: Fungi) => Promise<void>,
) {
  const isolated = await createIsolatedCliEnvironment();
  const directory = join(isolated.home, ".fungi", "service");
  const project = join(isolated.home, "project");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await mkdir(project);
  const service = spawn(
    [
      process.execPath,
      "--config=/dev/null",
      "--no-env-file",
      fixture,
      directory,
      replies,
    ],
    {
      cwd: project,
      env: isolated.env,
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  const fungi: Fungi = async (...args) => {
    const child = startCli(args, project, isolated.env);
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, code };
  };
  try {
    await until("the service did not register", () =>
      access(join(directory, "service.json")).then(
        () => true,
        () => false,
      ),
    );
    await body(fungi);
  } finally {
    // SIGTERM lets the service end the commands its Agent still runs.
    service.kill("SIGTERM");
    await service.exited;
    await isolated.cleanup();
  }
}

test.each(["empty", "thinking", "step-then-empty"])(
  "fungi run without an answer says so and exits 1 (%s)",
  (replies) =>
    withService(replies, async (fungi) => {
      const run = await fungi("run", "--yolo", "hello");
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(
        /^fungi: The Agent stopped without an answer.*fungi sessions show session_\w+\n$/u,
      );
      expect(run.code).toBe(1);
    }),
);

test("fungi run prints an answer cut at the length limit, says so and exits 1", () =>
  withService("length", async (fungi) => {
    const run = await fungi("run", "--yolo", "hello");
    expect(run.stdout).toBe("half an ans\n");
    expect(run.stderr).toMatch(/^fungi: The printed answer is not complete/u);
    expect(run.code).toBe(1);
  }));
