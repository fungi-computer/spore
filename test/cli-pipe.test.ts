import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";

test("a reader closing stdout is a successful CLI exit without an EPIPE diagnostic", async () => {
  const child = spawn(
    process.execPath,
    [
      "--config=/dev/null",
      "--no-env-file",
      fileURLToPath(new URL("../src/cli.tsx", import.meta.url)),
      "--help",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.destroy();
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const code = await new Promise<number | null>((done, reject) => {
    child.once("error", reject);
    child.once("exit", done);
  });
  expect(code).toBe(0);
  expect(stderr).toBe("");
});

for (const failedRead of [false, true])
  test(`closed board JSON output preserves ${failedRead ? "read failure" : "success"} status`, async () => {
    const isolated = await createIsolatedCliEnvironment();
    try {
      const root = join(isolated.home, "project");
      await mkdir(join(root, ".fungi"), { recursive: true });
      if (failedRead)
        await writeFile(join(root, ".fungi/agents"), "not a directory");
      const child = spawn(
        process.execPath,
        [
          "--config=/dev/null",
          "--no-env-file",
          fileURLToPath(new URL("../src/cli.tsx", import.meta.url)),
          "board",
          "--json",
          "-C",
          root,
        ],
        { env: isolated.env, stdio: ["ignore", "pipe", "pipe"] },
      );
      child.stdout.destroy();
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const code = await new Promise<number | null>((done, reject) => {
        child.once("error", reject);
        child.once("close", done);
      });
      expect(code).toBe(failedRead ? 1 : 0);
      if (failedRead) expect(stderr).toContain("fungi:");
      else expect(stderr).toBe("");
      expect(stderr).not.toContain("EPIPE");
    } finally {
      await isolated.cleanup();
    }
  });

for (const { tty, priorStatus, expectedStatus } of [
  { tty: true, priorStatus: 0, expectedStatus: 0 },
  { tty: false, priorStatus: 0, expectedStatus: 1 },
  { tty: true, priorStatus: 1, expectedStatus: 1 },
])
  test(`stdout EIO with tty=${String(tty)} preserves exit status ${String(expectedStatus)}`, async () => {
    const isolated = await createIsolatedCliEnvironment();
    try {
      const preload = join(isolated.home, "output-error.cjs");
      await writeFile(
        preload,
        `
const output = process.stdout;
Object.defineProperty(output, "isTTY", { value: ${String(tty)} });
process.exitCode = ${String(priorStatus)};
output.write = () => {
  queueMicrotask(() => output.emit("error", Object.assign(new Error("synthetic output failure"), { code: "EIO" })));
  return false;
};
`,
      );
      const child = spawn(
        process.execPath,
        [
          "--config=/dev/null",
          "--no-env-file",
          "--preload",
          preload,
          fileURLToPath(new URL("../src/cli.tsx", import.meta.url)),
          "--help",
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
      expect(code).toBe(expectedStatus);
      if (tty) expect(stderr).toBe("");
      else expect(stderr).toContain("synthetic output failure");
    } finally {
      await isolated.cleanup();
    }
  });
