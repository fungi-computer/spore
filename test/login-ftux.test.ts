import { parse } from "shell-quote";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import { runFungiCli } from "../src/cli.js";

function terminal() {
  const output = new PassThrough();
  let text = "";
  output.on("data", (value: Buffer) => {
    text += value.toString();
  });
  return { output, text: () => stripVTControlCharacters(text) };
}

function retryCommand(text: string): string {
  return (
    text
      .split("\n")
      .find((line) => /^(?:│ {2})?fungi login(?: |$)/u.test(line))
      ?.replace(/^│ {2}/u, "") ?? ""
  );
}

test("FTUX Fungi failure retry preserves the explicit provider and Hub", async () => {
  const { output, text } = terminal();
  const failure = new Error("Network refused sign-in");
  await assert.rejects(
    runFungiCli(
      [
        "login",
        "--provider",
        "fungi",
        "--hub",
        "https://staging.fungi.computer",
      ],
      { interactive: false, stdout: output },
      {
        browserAvailable: () => true,
        signInFungi: () => Promise.reject(failure),
      },
    ),
    (cause) => cause === failure,
  );
  expect(parse(retryCommand(text()))).toEqual([
    "fungi",
    "login",
    "--provider",
    "fungi",
    "--hub",
    "https://staging.fungi.computer",
  ]);
  output.destroy();
});

test("FTUX device approval shows how to cancel", async () => {
  const { output, text } = terminal();
  const failure = new Error("Stop at the approval boundary");
  await assert.rejects(
    runFungiCli(
      ["login", "--device", "--hub", "https://staging.fungi.computer"],
      { interactive: true, authOnly: true, stdout: output },
      {
        signInFungiDevice: (_endpoint, options) => {
          options.showDeviceCode({
            userCode: "SYNTHETIC",
            verificationUri: "https://staging.fungi.computer/device",
            verificationUriComplete: "https://staging.fungi.computer/device",
            expiresInSeconds: 600,
          });
          return Promise.reject(failure);
        },
      },
    ),
    (cause) => cause === failure,
  );
  expect(text()).toContain("Ctrl+C to cancel sign-in");
  output.destroy();
});

async function cancelFungiSignIn() {
  const { output, text } = terminal();
  const signals = new EventEmitter();
  const outcome = await runFungiCli(
    ["login", "--provider", "fungi", "--hub", "https://staging.fungi.computer"],
    { interactive: true, stdout: output, signals },
    {
      browserAvailable: () => false,
      signInFungiDevice: (_endpoint, options) =>
        new Promise<void>((_resolve, reject) => {
          assert.ok(options.signal);
          options.signal.addEventListener(
            "abort",
            () => {
              reject(
                new DOMException("Device approval interrupted", "AbortError"),
              );
            },
            { once: true },
          );
          output.write("^C");
          queueMicrotask(() => signals.emit("SIGINT"));
        }),
    },
  ).then(
    () => undefined,
    (cause: unknown) => cause,
  );
  return { output, text, signals, outcome };
}

// Read the advice whether old code rejects or current code returns normally:
// this regression isolates the lost destination from the exit-status fix.
test("FTUX cancelled Fungi retry retains its provider and Hub", async () => {
  const { output, text, outcome } = await cancelFungiSignIn();
  const advice = outcome instanceof Error ? outcome.message : text();
  expect(parse(retryCommand(advice))).toEqual([
    "fungi",
    "login",
    "--provider",
    "fungi",
    "--hub",
    "https://staging.fungi.computer",
  ]);
  output.destroy();
});

test("FTUX Fungi Ctrl+C is one framed cancellation on a new line and returns normally", async () => {
  const { output, text, signals, outcome } = await cancelFungiSignIn();
  expect(outcome).toBeUndefined();
  expect(text()).toMatch(/\^C\r?\n/u);
  expect(text()).toContain("└  Sign-in cancelled.");
  expect(parse(retryCommand(text()))).toEqual([
    "fungi",
    "login",
    "--provider",
    "fungi",
    "--hub",
    "https://staging.fungi.computer",
  ]);
  expect(text().match(/Sign-in cancelled/g)).toHaveLength(1);
  expect(text()).not.toContain("fungi:");
  expect(text()).not.toContain("Fungi login complete");
  expect(signals.listenerCount("SIGINT")).toBe(0);
  output.destroy();
});

// A retry must survive a paste without repairing its whitespace/punctuation.
test("review retry is a standalone literal command that pastes into a real shell", async () => {
  const { output, text, outcome } = await cancelFungiSignIn();
  const expected =
    "fungi login --provider fungi --hub https://staging.fungi.computer";
  const line = text()
    .split("\n")
    .find((row) => row.startsWith("│  fungi login"));
  expect(outcome).toBeUndefined();
  expect(line).toBe(`│  ${expected}`);
  const root = await mkdtemp(join(tmpdir(), "fungi-retry-paste-"));
  try {
    await writeFile(join(root, "fungi"), "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
    await chmod(join(root, "fungi"), 0o700);
    const result = spawnSync("/bin/sh", ["-c", line?.slice(3) ?? ""], {
      env: { PATH: root + ":/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      "login",
      "--provider",
      "fungi",
      "--hub",
      "https://staging.fungi.computer",
    ]);
  } finally {
    output.destroy();
    await rm(root, { recursive: true, force: true });
  }
});

test("review retry quotes a provider argument only when it needs quoting", async () => {
  const { output, text } = terminal();
  const failure = new Error("Fixture login refusal");
  await assert.rejects(
    runFungiCli(
      ["login", "--provider", "provider's $LABEL", "--auth-type", "oauth"],
      { interactive: false, stdout: output },
      { runAuth: () => Promise.reject(failure) },
    ),
    (cause) => cause === failure,
  );
  const command = text()
    .split("\n")
    .find((row) => row.startsWith("fungi login"));
  expect(command).toBeDefined();
  const root = await mkdtemp(join(tmpdir(), "fungi-retry-quote-"));
  try {
    await writeFile(join(root, "fungi"), "#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
    await chmod(join(root, "fungi"), 0o700);
    const result = spawnSync("/bin/sh", ["-c", command ?? ""], {
      env: { PATH: root + ":/usr/bin:/bin", LABEL: "expanded" },
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      "login",
      "--provider",
      "provider's $LABEL",
      "--auth-type",
      "oauth",
    ]);
  } finally {
    output.destroy();
    await rm(root, { recursive: true, force: true });
  }
});
