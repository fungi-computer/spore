import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { expect, test, beforeEach, afterEach } from "bun:test";
import { runFungiCli } from "../src/cli.js";

const display = process.env.DISPLAY;
const ssh = process.env.SSH_CONNECTION;
beforeEach(() => {
  process.env.DISPLAY = ":fixture";
  delete process.env.SSH_CONNECTION;
});
afterEach(() => {
  if (display === undefined) delete process.env.DISPLAY;
  else process.env.DISPLAY = display;
  if (ssh === undefined) delete process.env.SSH_CONNECTION;
  else process.env.SSH_CONNECTION = ssh;
});

for (const [label, args, recovery] of [
  [
    "model provider",
    ["--provider", "openai", "--auth-type", "oauth"],
    "To try again, run:\nfungi login --provider openai --auth-type oauth",
  ],
  [
    "Fungi account",
    ["--provider", "fungi"],
    "To try again, run:\nfungi login --provider fungi",
  ],
  [
    "custom Hub",
    ["--provider", "fungi", "--hub", "https://custom.test"],
    "To try again, run:\nfungi login --provider fungi --hub https://custom.test",
  ],
  [
    "Team MCP endpoint",
    ["--fungi-mcp", "https://custom.test/api/teams/team-1/mcp"],
    "To try again, run:\nfungi login --fungi-mcp https://custom.test/api/teams/team-1/mcp",
  ],
] as const) {
  for (const message of [
    "Login cancelled.",
    "Provider could not be reached.",
  ]) {
    test(`${label} login preserves ${message} and its retry destination`, async () => {
      const failure = new Error(message);
      let output = "";
      await assert.rejects(
        runFungiCli(
          ["login", ...args],
          {
            interactive: false,
            stdout: {
              write: (chunk) => {
                output += String(chunk);
                return true;
              },
            },
          },
          {
            readFungiStatus: () => Promise.resolve(undefined),
            runAuth: () => Promise.reject(failure),
            browserAvailable: () => true,
            signInFungi: () => Promise.reject(failure),
          },
        ),
        (cause) => cause === failure,
      );
      expect(output).toContain(recovery);
      expect(output).not.toContain("complete");
    });
  }
}

for (const provider of ["openai", "fungi"]) {
  test(`successful ${provider} login does not print failure recovery`, async () => {
    let output = "";
    await runFungiCli(
      ["login", "--provider", provider],
      {
        interactive: false,
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
      },
      {
        readFungiStatus: () => Promise.resolve(undefined),
        runAuth: () => Promise.resolve(),
        browserAvailable: () => true,
        signInFungi: () => Promise.resolve(),
      },
    );
    expect(output).not.toContain("To try again");
    if (provider === "fungi") expect(output).toContain("Fungi login complete");
  });
}

test("provider logout failures do not suggest logging in", async () => {
  const failure = new Error("Could not clear credentials.");
  let output = "";
  await assert.rejects(
    runFungiCli(
      ["logout", "--provider", "openai"],
      {
        interactive: false,
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
      },
      { runAuth: () => Promise.reject(failure) },
    ),
    (cause) => cause === failure,
  );
  expect(output).not.toContain("To try again");
});

test("cancelling the Team chooser after browser sign-in shows Fungi retry guidance", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let shown = "";
  let cancelled = false;
  output.on("data", (chunk: Buffer) => {
    shown += stripVTControlCharacters(chunk.toString());
    if (!cancelled && shown.includes("Which Team pays for Fungi models?")) {
      cancelled = true;
      queueMicrotask(() => input.write("\u0003"));
    }
  });
  await runFungiCli(
    ["login", "--provider", "fungi"],
    { interactive: true, stdin: input, stdout: output },
    {
      readFungiStatus: () => Promise.resolve(undefined),
      browserAvailable: () => true,
      signInFungi: async (_endpoint, options) => {
        assert.ok(options.chooseTeam);
        await options.chooseTeam([
          { teamId: "team-1", name: "Garden", handle: "garden" },
        ]);
      },
    },
  );
  expect(shown.split("\n")).toContain("│  fungi login --provider fungi");
  expect(shown).not.toContain("Fungi login complete");
});

test("fungi login --device shows the page and code, then signs in to the Hub", async () => {
  let output = "";
  const endpoints: string[] = [];
  await runFungiCli(
    ["login", "--device", "--hub", "https://custom.test"],
    {
      interactive: false,
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      readFungiStatus: () => Promise.resolve(undefined),
      browserAvailable: () => true,
      signInFungi: () => Promise.reject(new Error("browser login used")),
      signInFungiDevice: (endpoint, options) => {
        endpoints.push(endpoint);
        options.showDeviceCode({
          userCode: "BCDFGHJK",
          verificationUri: "https://custom.test/device",
          verificationUriComplete:
            "https://custom.test/device?user_code=BCDFGHJK",
          expiresInSeconds: 600,
        });
        return Promise.resolve();
      },
    },
  );
  expect(endpoints).toEqual(["https://custom.test/"]);
  const shown = stripVTControlCharacters(output);
  expect(shown).toContain("https://custom.test/device");
  expect(shown).toContain("BCDFGHJK");
  expect(shown).toContain("expires in 10 minutes");
  expect(shown).toContain("Fungi login complete");
});

test("fungi login --device in a terminal prints a code even with a browser available", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let shown = "";
  output.on("data", (chunk: Buffer) => {
    shown += stripVTControlCharacters(chunk.toString());
    // The chooser would wait for a key forever; end it so the test can fail.
    if (shown.includes("How should fungi reach a model?"))
      queueMicrotask(() => input.write("\u0003"));
  });
  await runFungiCli(
    ["login", "--device"],
    { interactive: true, stdin: input, stdout: output, authOnly: true },
    {
      readFungiStatus: () => Promise.resolve(undefined),
      browserAvailable: () => true,
      signInFungi: () => Promise.reject(new Error("browser login used")),
      signInFungiDevice: (_endpoint, options) => {
        options.showDeviceCode({
          userCode: "BCDFGHJK",
          verificationUri: "https://custom.test/device",
          verificationUriComplete:
            "https://custom.test/device?user_code=BCDFGHJK",
          expiresInSeconds: 600,
        });
        return Promise.resolve();
      },
    },
  );
  expect(shown).not.toContain("How should fungi reach a model?");
  expect(shown).toContain("BCDFGHJK");
  expect(shown).toContain("Fungi login complete");
});

test("a failed device login names its own retry", async () => {
  const failure = new Error("Device sign-in was denied in the browser.");
  let output = "";
  await assert.rejects(
    runFungiCli(
      ["login", "--device"],
      {
        interactive: false,
        stdout: {
          write: (chunk) => {
            output += String(chunk);
            return true;
          },
        },
      },
      {
        readFungiStatus: () => Promise.resolve(undefined),
        signInFungiDevice: () => Promise.reject(failure),
      },
    ),
    (cause) => cause === failure,
  );
  expect(output).toContain("To try again, run:\nfungi login --device");
});

for (const args of [
  ["status", "--device"],
  ["login", "--device", "--provider", "openai"],
  ["login", "--device", "--method", "browser"],
]) {
  test(`refuses ${args.join(" ")}`, async () => {
    await assert.rejects(
      runFungiCli(
        args,
        { interactive: false },
        {
          readFungiStatus: () => Promise.resolve(undefined),
          signInFungiDevice: () => Promise.reject(new Error("must not run")),
        },
      ),
      /--device/u,
    );
  });
}

test("SSH sign-in offers device approval without opening a browser or printing diagnostics", async () => {
  process.env.SSH_CONNECTION = "fixture ssh connection";
  let output = "";
  await runFungiCli(
    ["login", "--provider", "fungi"],
    {
      interactive: false,
      stdout: {
        write: (text) => {
          output += String(text);
          return true;
        },
      },
    },
    {
      readFungiStatus: () => Promise.resolve(undefined),
      browserAvailable: () => false,
      signInFungi: () =>
        Promise.reject(new Error("browser must not open over SSH")),
      signInFungiDevice: (_endpoint, options) => {
        options.showDeviceCode({
          userCode: "BCDFGHJK",
          verificationUri: "https://custom.test/device",
          verificationUriComplete:
            "https://custom.test/device?user_code=BCDFGHJK",
          expiresInSeconds: 600,
        });
        return Promise.resolve();
      },
    },
  );
  expect(output).toContain(
    "No browser available here. Sign in from any device.",
  );
  expect(output.match(/BCDFGHJK/g)).toHaveLength(1);
  expect(output.match(/https:\/\/custom.test\/device/g)).toHaveLength(1);
  expect(output).not.toContain("local-runtime");
});

test("Ctrl-C during device approval prints one cancellation with a retry command", async () => {
  const signals = new EventEmitter();
  let output = "";
  await runFungiCli(
    ["login", "--device"],
    {
      interactive: false,
      signals,
      stdout: {
        write: (text) => {
          output += String(text);
          return true;
        },
      },
    },
    {
      readFungiStatus: () => Promise.resolve(undefined),
      signInFungiDevice: (_endpoint, options) =>
        new Promise((_resolve, reject) => {
          assert.ok(options.signal);
          options.signal.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
          queueMicrotask(() => signals.emit("SIGINT"));
        }),
    },
  );
  expect(output).toContain(
    "Sign-in cancelled. To try again, run:\nfungi login --device",
  );
  expect(output).not.toContain("Fungi login complete");
  expect(signals.listenerCount("SIGINT")).toBe(0);
});
