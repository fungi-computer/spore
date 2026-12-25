import { localServiceReady } from "./fixtures/local-service-status.js";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { runFungiCli } from "../src/cli.js";
import { helpFor } from "../src/cli-help.js";
import { vmCommandHelp } from "../src/vm-command.js";
import { runDoctor } from "../src/doctor.js";

const commands = [
  "new",
  "resume",
  "sessions",
  "agents",
  "run",
  "acp",
  "login",
  "logout",
  "status",
  "account",
  "doctor",
  "computers",
  "computer",
  "mcp",
  "extension",
  "stop",
  "update",
  "serve",
  "git-credential",
  "help",
];

test("every dispatched command has identical help through both spellings and fits 80 columns", async () => {
  for (const command of commands) {
    const texts: string[] = [];
    for (const args of [
      [command, "--help"],
      ["help", command],
    ]) {
      let text = "";
      await runFungiCli(args, {
        stdout: {
          write(chunk) {
            text += String(chunk);
            return true;
          },
        },
      });
      texts.push(text);
    }
    expect(texts[0], command).toBe(texts[1]);
    for (const line of helpFor(command).split("\n")) {
      expect(line.length, `${command}: ${line}`).toBeLessThanOrEqual(80);
    }
  }
  expect(helpFor(undefined)).not.toMatch(/serve|git-credential|from-source/u);
  expect(helpFor("new")).not.toContain("--fungi-mcp");
  expect(helpFor("sessions")).toContain("schemaVersion 2");
});

test("help descriptions share column 33", () => {
  for (const command of [
    undefined,
    "new",
    "resume",
    "run",
    "login",
    "logout",
    "status",
    "serve",
    "computer",
  ]) {
    for (const line of helpFor(command).split("\n")) {
      const row = /^\s{2,6}\S.*?\s{2,}(\S.*)$/u.exec(line);
      if (row?.[1] !== undefined) expect(line.indexOf(row[1]), line).toBe(33);
    }
  }
});

test("doctor prints its title once", async () => {
  let text = "";
  await runDoctor({
    sandbox: () => undefined,
    localServiceStart: () => Promise.resolve(localServiceReady),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    fungiAccount: () => Promise.resolve(undefined),
    version: "test",
    connect: () => Promise.resolve(false),
    write: (chunk) => {
      text += chunk;
    },
  });
  expect(
    text.split("\n").filter((line) => line === "Installation checks"),
  ).toHaveLength(1);
});

test("top-level help lists login once and names the printed version", () => {
  const help = helpFor(undefined);
  expect(help.match(/^ {2}fungi login /gmu)).toHaveLength(1);
  expect(help).toContain("Print the fungi CLI version");
  expect(help).not.toContain("git init");
});

test("computers without a Team address says how to choose one, signed in or not", async () => {
  const { createIsolatedCliEnvironment } =
    await import("./cli-test-isolation.js");
  const isolated = await createIsolatedCliEnvironment();
  try {
    await assert.rejects(
      runFungiCli(
        ["computers"],
        { cwd: isolated.home, interactive: false },
        {},
        isolated.home,
      ),
      /^Error: This folder has no Team address yet\..*fungi account teams lists your Team IDs; if you are not signed in, run fungi login first\.$/u,
    );
  } finally {
    await isolated.cleanup();
  }
});

test("login help uses the fungi product name", () => {
  expect(helpFor("login")).toContain("how fungi should reach a model");
  expect(helpFor("login")).not.toContain("Shiitake");
});

test("first-run help uses the fungi product name across every command", () => {
  for (const command of [undefined, ...commands])
    expect(helpFor(command)).not.toContain("Shiitake");
  expect(vmCommandHelp).toContain("Open fungi in a Lima Linux VM");
  expect(vmCommandHelp).not.toContain("Shiitake");
});
