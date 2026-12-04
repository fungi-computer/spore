import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readComputerCreateInput } from "../src/computer-create-input.js";

test("refuses oversized files, malformed setup and directories without returning their contents", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "computer-create-input-"));
  try {
    await writeFile(join(cwd, "large"), Buffer.alloc(131_073));
    await assert.rejects(
      readComputerCreateInput({ cwd, files: ["large=/workspace/large"] }),
      /exceeds 131072 bytes/,
    );
    await assert.rejects(
      readComputerCreateInput({ cwd, files: [".=/workspace/folder"] }),
      /regular file/,
    );
    await writeFile(join(cwd, "setup"), Buffer.from([255]));
    await assert.rejects(
      readComputerCreateInput({ cwd, setupFile: "setup" }),
      /valid UTF-8/,
    );
    await writeFile(join(cwd, "setup"), "a".repeat(16_385));
    await assert.rejects(
      readComputerCreateInput({ cwd, setupFile: "setup" }),
      /16384 characters/,
    );
    await writeFile(join(cwd, "setup"), "echo\0private");
    await assert.rejects(
      readComputerCreateInput({ cwd, setupFile: "setup" }),
      /without NUL/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("refuses aggregate limits and overlapping file destinations", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "computer-create-input-"));
  try {
    await writeFile(join(cwd, "file"), Buffer.alloc(131_072));
    await assert.rejects(
      readComputerCreateInput({
        cwd,
        files: Array.from(
          { length: 9 },
          (_, i) => `file=/workspace/${String(i)}`,
        ),
      }),
      /1 MiB/,
    );
    await assert.rejects(
      readComputerCreateInput({
        cwd,
        files: ["file=/workspace/a", "file=/workspace/a/b"],
      }),
      /overlaps/,
    );
    await assert.rejects(
      readComputerCreateInput({
        cwd,
        files: Array(101).fill("file=/workspace/a"),
      }),
      /100 initial files/,
    );
    await assert.rejects(
      readComputerCreateInput({
        cwd,
        env: Array.from({ length: 101 }, (_, i) => `NAME${String(i)}=x`),
      }),
      /100 entries/,
    );
    await assert.rejects(
      readComputerCreateInput({ cwd, env: [`NAME=${"x".repeat(65_536)}`] }),
      /64 KiB/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("checks the Computer path limit before reading an initial file", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "computer-create-path-"));
  try {
    const path = `/workspace/${"a".repeat(4096 - "/workspace/".length)}`;
    await assert.rejects(
      readComputerCreateInput({ cwd, files: [`missing=${path}a`] }),
      /at most 4096 characters/,
    );
    await writeFile(join(cwd, "file"), "contents");
    const result = await readComputerCreateInput({
      cwd,
      files: [`file=${path}`],
    });
    assert.equal(result.files?.[0]?.path, path);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
