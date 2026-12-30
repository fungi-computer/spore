import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoveryProblemMessage } from "../src/session-navigation.js";
import {
  folderGoneMessage,
  lostWorkingFolderMessage,
  requireProjectFolder,
} from "../src/working-folder.js";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";

const bundleDirectory = await mkdtemp(
  fileURLToPath(
    new URL("../../../.botanical/deleted-folder-bundle-", import.meta.url),
  ),
);
const bundledCli = join(bundleDirectory, "dist/cli.js");
// Like the installed package, the bundle must be able to load its externals.
// The runtime owns keyring/Miniflare; the terminal client owns OpenTUI.
const externals = [
  ["miniflare", "../../../runtimes/local/node_modules/miniflare"],
  ["@opentui/core", "../node_modules/@opentui/core"],
  ["@napi-rs/keyring", "../../../runtimes/local/node_modules/@napi-rs/keyring"],
] as const;
beforeAll(async () => {
  for (const [name, source] of externals) {
    const target = join(bundleDirectory, "node_modules", name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(await realpath(new URL(source, import.meta.url)), target);
  }
  const result = await Bun.build({
    entrypoints: [fileURLToPath(new URL("../dist/cli.js", import.meta.url))],
    outdir: join(bundleDirectory, "dist"),
    target: "bun",
    minify: true,
    external: externals.map(([name]) => name),
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  expect(result.success).toBe(true);
});
afterAll(() => rm(bundleDirectory, { recursive: true, force: true }));

const gone = (code: string) => Object.assign(new Error("cwd failed"), { code });

test("a deleted working folder reads as one plain sentence naming $PWD", () => {
  expect(
    lostWorkingFolderMessage(() => {
      throw gone("ENOENT");
    }, "/tmp/project"),
  ).toBe(
    "This folder no longer exists: /tmp/project. Open a terminal in an existing folder and run fungi again.",
  );
  expect(lostWorkingFolderMessage(() => "/tmp/project", "/x")).toBeUndefined();
  expect(() =>
    lostWorkingFolderMessage(() => {
      throw gone("EACCES");
    }, "/x"),
  ).toThrow("cwd failed");
});

test("--cd to a missing folder names it", () => {
  expect(() => {
    requireProjectFolder("/nonexistent/fungi-gone");
  }).toThrow(folderGoneMessage("/nonexistent/fungi-gone"));
});

test("resume says which Agent folder is gone and offers a fresh start", () => {
  const message = discoveryProblemMessage([
    { kind: "folder_gone", folder: "deleted/sub" },
  ]);
  expect(message).toContain("deleted/sub");
  expect(message).toContain("Run fungi new to start fresh");
});

for (const entry of ["../src/cli.tsx", "../dist/cli.js", bundledCli])
  for (const args of [[], ["oyster", "try"]])
    test(`${entry}: ${["fungi", ...args].join(" ")} in a deleted folder prints one sentence, exits 1, no stack`, async () => {
      const isolated = await createIsolatedCliEnvironment();
      try {
        const parent = await mkdtemp(
          fileURLToPath(
            new URL("../../../.botanical/fungi-gone-cwd-", import.meta.url),
          ),
        );
        const folder = join(parent, "removed");
        const cli = fileURLToPath(new URL(entry, import.meta.url));
        // The shell removes its own folder, then execs fungi with $PWD intact.
        const child = spawn(
          "sh",
          [
            "-c",
            'mkdir "$1" && cd "$1" && rmdir "$1" && shift && exec "$@"',
            "sh",
            folder,
            process.execPath,
            "--config=/dev/null",
            "--no-env-file",
            cli,
            ...args,
          ],
          {
            cwd: parent,
            env: { ...isolated.env, PWD: folder },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        const code = await new Promise<number | null>((done, reject) => {
          child.once("error", reject);
          child.once("close", done);
        });
        expect(code).toBe(1);
        expect(stderr).toBe(`fungi: ${folderGoneMessage(folder)}\n`);
        await rm(parent, { recursive: true, force: true });
      } finally {
        await isolated.cleanup();
      }
    });

for (const args of [
  ["resume", "--last"],
  ["run", "hello"],
  ["new"],
  ["oyster", "try"],
])
  test(`fungi ${args.join(" ")} -C <deleted folder> names the folder`, async () => {
    const isolated = await createIsolatedCliEnvironment();
    try {
      const folder = join(isolated.home, "deleted-project");
      const child = spawn(
        process.execPath,
        [
          "--config=/dev/null",
          "--no-env-file",
          fileURLToPath(new URL("../src/cli.tsx", import.meta.url)),
          ...args,
          "-C",
          folder,
        ],
        { env: isolated.env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const code = await new Promise<number | null>((done, reject) => {
        child.once("error", reject);
        child.once("close", done);
      });
      expect(code).toBe(1);
      expect(stderr).toBe(`fungi: ${folderGoneMessage(folder)}\n`);
    } finally {
      await isolated.cleanup();
    }
  });
