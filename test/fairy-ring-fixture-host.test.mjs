import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { URL, fileURLToPath } from "node:url";
import { test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import host from "./fixtures/fairy-ring-extension/host.mjs";

test("the frozen Fairy Ring fixture declares its actual host and dashboard entrypoints", async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL("./fixtures/fairy-ring-extension/package.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(manifest.exports["./host"], "./host.mjs");
  assert.ok(host, "the declared host export loads");
  assert.deepEqual(manifest.fungi.terminals[0].command, [
    "./bin/fairy-ring-tui",
  ]);
});

test("the declared Fairy Ring launcher uses the core dashboard interface without extra permission flags", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "fairy-launcher-contract-"));
  const bin = join(scratch, "bin");
  try {
    await mkdir(bin);
    await writeFile(
      join(bin, "fairy-ring"),
      `#!/bin/sh
if [ "$#" -ne 1 ] || [ "$1" != tui ]; then
  printf 'unsupported dashboard arguments\\n' >&2
  exit 2
fi
printf '%s\\n' "$@"
`,
      { mode: 0o700 },
    );
    const directory = fileURLToPath(
      new URL("./fixtures/fairy-ring-extension/", import.meta.url),
    );
    const child = spawnSync("./bin/fairy-ring-tui", [], {
      cwd: directory,
      env: { HOME: scratch, PATH: bin },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(child.status, 0);
    assert.equal(child.stdout, "tui\n");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("the Fairy Ring launcher preserves a missing core failure", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "fairy-launcher-missing-"));
  try {
    const directory = fileURLToPath(
      new URL("./fixtures/fairy-ring-extension/", import.meta.url),
    );
    const child = spawnSync("./bin/fairy-ring-tui", [], {
      cwd: directory,
      env: { HOME: scratch, PATH: scratch },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(child.status, 127);
    assert.match(child.stderr, /fairy-ring/u);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
