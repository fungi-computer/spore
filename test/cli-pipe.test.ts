import { test, expect } from "bun:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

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
