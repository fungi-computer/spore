import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import createFungiApp from "../../../packages/create-fungi-app/package.json" with { type: "json" };
import oyster from "../../../packages/oyster/package.json" with { type: "json" };
import {
  DoorFailure,
  doorNodeMinimum,
  runDoorCommand,
} from "../src/door-command.js";

test("the launcher names a missing runtime package without a stack", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-launcher-"));
  try {
    const launcher = join(root, "dist/fungi.cjs");
    const native = join(
      root,
      `node_modules/@fungi.computer/spore-native-${process.platform}-${process.arch}/bin`,
    );
    await mkdir(join(root, "dist"));
    await mkdir(native, { recursive: true });
    await writeFile(join(native, "fungi-apply-patch"), "");
    await writeFile(join(root, "package.json"), '{"version":"1.2.3"}');
    await copyFile(join(import.meta.dir, "../scripts/fungi.cjs"), launcher);
    const result = spawnSync("node", [launcher], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toStartWith("Fungi's runtime package for ");
    expect(result.stderr).toContain(
      "npm i -g @fungi.computer/spore@1.2.3 --include=optional",
    );
    expect(result.stderr).not.toContain("Cannot find module");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const door = (nodeVersion: string, ran: string[]) =>
  runDoorCommand({
    group: "oyster",
    args: ["try"],
    cwd: tmpdir(),
    sporeVersion: "1.2.3",
    stdout: { write: () => true },
    nodeVersion: () => nodeVersion,
    runner: (invocation) => {
      ran.push(invocation.command);
      return Promise.resolve(0);
    },
  });

test("fungi oyster try refuses an older Node before downloading Oyster", async () => {
  const ran: string[] = [];
  const failure: unknown = await door("22.13.0", ran).then(
    () => undefined,
    (cause: unknown) => cause,
  );
  expect(failure).toEqual(
    new DoorFailure(
      "fungi oyster try needs Node 24.2 or newer; the node on your PATH is 22.13.0.",
      "Install Node 24.2 or newer from https://nodejs.org, then run fungi oyster try again.",
    ),
  );
  expect(ran).toEqual([]);
  await door("24.2.0", ran);
  expect(ran).toEqual(["npm"]);
});

test("the door's Node floor is the engines floor of both packages", () => {
  for (const { engines } of [oyster, createFungiApp])
    expect(engines.node).toBe(`>=${doorNodeMinimum.join(".")}`);
});
