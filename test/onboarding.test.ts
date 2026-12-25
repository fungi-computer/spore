import { localServiceReady } from "./fixtures/local-service-status.js";
import { EventEmitter } from "node:events";
import { AppError, describeAppError } from "@fungi.computer/agar/errors";
import { expect, mock, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import {
  hasOnboarding,
  modelLoginMissing,
  runOnboarding,
} from "../src/onboarding.js";
import {
  linearAuthInteraction,
  runLocalAuthCli,
} from "@fungi.computer/truffle/auth";
import { openPrivateModels } from "@fungi.computer/truffle";
import { runDoctor } from "../src/doctor.js";
import {
  subscriptionChoices,
  type SubscriptionChoice,
} from "../src/sign-in-choice.js";

/** What Local offers with Pi's own OpenAI entry, as the login registry lists it. */
const subscriptions: readonly SubscriptionChoice[] = subscriptionChoices([
  {
    id: "openai",
    name: "OpenAI",
    methods: [
      { kind: "api_key", label: "OpenAI API key" },
      { kind: "subscription", label: "Sign in with ChatGPT" },
    ],
  },
]);

test("a pipe skips every setup step without persisting consent; --yes saves local-only", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-onboarding-"));
  const path = join(root, "onboarding.json");
  let output = "";
  const unexpected = () =>
    Promise.reject(new Error("Non-interactive onboarding attempted login"));
  try {
    expect(await hasOnboarding(path)).toBe(false);
    expect(
      await runOnboarding({
        interactive: false,
        yes: false,
        path,
        write: (text) => {
          output += text;
        },
        subscriptions,
        signIn: unexpected,
      }),
    ).toBe(false);
    expect(await hasOnboarding(path)).toBe(false);
    expect(output).toContain("fungi doctor");
    expect(output).toContain("ChatGPT subscription (recommended)");
    expect(output.indexOf("subscription")).toBeLessThan(
      output.indexOf("sign in to Fungi"),
    );
    expect(
      await runOnboarding({
        interactive: true,
        yes: true,
        path,
        write: (text) => {
          output += text;
        },
        subscriptions,
        signIn: unexpected,
      }),
    ).toBe(false);
    expect(await hasOnboarding(path)).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      door: "later",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** Answer each prompt once it has drawn, the way a person would. */
function keys(answers: readonly string[]) {
  const input = new PassThrough();
  let output = "";
  let next = 0;
  const prompts = [/How should fungi reach a model\?/u];
  return {
    input,
    output: () => output,
    write(text: string) {
      output += text;
      const answer = answers[next];
      const prompt = prompts[next];
      if (answer !== undefined && prompt?.test(output)) {
        next += 1;
        setTimeout(() => input.write(answer), 10);
      }
    },
  };
}

test("first run asks one question, signs in once, and opens fungi by default", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-onboarding-"));
  const path = join(root, "onboarding.json");
  const doors: string[] = [];
  const terminal = keys(["\r"]);
  try {
    const start = await runOnboarding({
      interactive: true,
      yes: false,
      path,
      input: terminal.input,
      write: (text) => {
        terminal.write(text);
      },
      subscriptions,
      signIn: (door) => {
        doors.push(door);
        return Promise.resolve();
      },
    });
    const screen = stripVTControlCharacters(terminal.output());
    if (process.env.TUI_UX_CAPTURE_DIR)
      await writeFile(
        join(process.env.TUI_UX_CAPTURE_DIR, "08-onboarding.txt"),
        screen,
      );
    expect(start).toBe(true);
    expect(doors).toEqual(["subscription"]);
    expect(screen).toContain("fungi · Your ideas, growing.");
    expect(screen).not.toContain("Shiitake");
    expect(screen).toContain("Esc to skip");
    expect(screen).toContain("Use my ChatGPT subscription (recommended)");
    expect(screen.indexOf("Use my ChatGPT")).toBeLessThan(
      screen.indexOf("Sign in to Fungi"),
    );
    expect(screen).not.toContain("Sign in to Fungi (recommended)");
    expect(screen).toContain("Use an API key");
    expect(screen).toContain("Skip for now");
    expect(screen).not.toContain("Team MCP");
    expect(screen).not.toContain("Open Fungi now?");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      door: "subscription",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [label, input] of [
  ["Skip for now", "\u001B[B\u001B[B\u001B[B\r"],
  ["Escape", "\u001B"],
] as const)
  test(label + " opens chat without starting a login", async () => {
    const root = await mkdtemp(join(tmpdir(), "fungi-onboarding-"));
    const path = join(root, "onboarding.json");
    const terminal = keys([input]);
    try {
      const start = await runOnboarding({
        interactive: true,
        yes: false,
        path,
        input: terminal.input,
        write: (text) => {
          terminal.write(text);
        },
        subscriptions,
        signIn: () => Promise.reject(new Error("Skip attempted a login")),
      });
      expect(start).toBe(true);
      expect(stripVTControlCharacters(terminal.output())).not.toContain(
        "Open Fungi now?",
      );
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
        version: 1,
        door: "later",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

test("non-interactive login rejects credential prompts instead of consuming stdin", async () => {
  await assert.rejects(
    linearAuthInteraction(false).prompt({ type: "secret", message: "API key" }),
    /needs an interactive terminal/u,
  );
});

test("doctor reports actual failed checks without exposing credentials or blocking later checks", async () => {
  let output = "";
  const result = await runDoctor({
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
    version: "0.1.0",
    connect: () => Promise.resolve(false),
    write: (text) => {
      output += text;
    },
  });
  expect(result).toBe(false);
  expect(output).toContain("PASS Local diagnostics: ACTIVE");
  expect(output).toContain("SETUP Fungi sign-in: Not signed in to Fungi.");
  expect(output).toContain("SETUP Fungi models: Not set up.");
  expect(output).toContain("Next: fungi login to connect a model.");
  expect(output).not.toContain("FAIL sign-in");
  expect(output).toContain(`Platform: ${process.platform} ${process.arch}`);
  expect(output).toContain("glibc:");
  expect(output).toContain(
    "FAIL connectivity: Endpoint unavailable. Check your network connection, then run fungi doctor.",
  );
  expect(output).toContain("PASS version: 0.1.0");
});

test("doctor treats an untouched install as unfinished setup, not failure", async () => {
  let output = "";
  const passed = await runDoctor({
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
    version: "0.1.0",
    connect: () => Promise.resolve(true),
    write: (text) => {
      output += text;
    },
  });
  expect(passed).toBe(true);
  expect(output).not.toContain("FAIL");
  expect(output).toContain("Next: fungi login to connect a model.");
});

test("doctor reports Fungi readiness separately from a working subscription", async () => {
  let output = "";
  const checked: string[] = [];
  const passed = await runDoctor({
    sandbox: () => undefined,
    localServiceStart: () => Promise.resolve(localServiceReady),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: (provider) => {
        checked.push(provider);
        return Promise.resolve(
          provider === "fungi" ? undefined : { type: "oauth" },
        );
      },
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    fungiAccount: () =>
      Promise.resolve({
        issuer: "https://hub.test",
        accessExpiresAt: new Date(0),
        team: { teamId: "team-1", name: "Garden", handle: "garden" },
      }),
    version: "0.1.0",
    connect: () => Promise.resolve(true),
    write: (text) => {
      output += text;
    },
  });
  expect(passed).toBe(false);
  expect(checked).toContain("fungi");
  expect(output).toContain("PASS sign-in: Saved Fungi login · Garden");
  expect(output).toContain("FAIL Fungi models");
  expect(output).toContain(
    "FAIL Fungi models: Sign in to Fungi with fungi login --provider fungi",
  );
  expect(output).not.toContain("Use your own ChatGPT subscription");
});

test("doctor reports saved Fungi sign-in and a ready model without credential values", async () => {
  let output = "";
  const passed = await runDoctor({
    sandbox: () => undefined,
    localServiceStart: () =>
      Promise.resolve({
        protocol: 7,
        version: "source",
        serviceId: "owned-onboarding-fixture",
        pid: 1,
        baseUrl: "http://127.0.0.1:12345",
        diagnostics: { state: "active" },
      }),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve({ type: "oauth" }),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    fungiAccount: () =>
      Promise.resolve({
        issuer: "https://hub.test",
        accessExpiresAt: new Date(Date.now() + 60000),
        team: { teamId: "team-1", name: "Garden", handle: "garden" },
      }),
    version: "0.0.1",
    connect: () => Promise.resolve(true),
    write: (text) => {
      output += text;
    },
  });
  expect(passed).toBe(true);
  expect(output).toContain("PASS sign-in: Saved Fungi login · Garden");
  expect(output).toContain("PASS Fungi models: selected Team ready");
  expect(output).toContain("PASS version: 0.0.1 (installed)");
  expect(output).not.toContain("https://hub.test");
  expect(output).not.toContain("team-1");
});

test("first-run setup is skipped when any provider already has a login", async () => {
  const signedIn = (id: string) => ({
    getAuth: () => Promise.resolve(undefined),
    getProviders: () => [
      { id: "fungi" },
      { id: "anthropic" },
      { id: "openai" },
    ],
    checkAuth: (provider: string) =>
      Promise.resolve(provider === id ? { type: "oauth" } : undefined),
  });
  expect(await modelLoginMissing(signedIn("anthropic"))).toBe(false);
  expect(await modelLoginMissing(signedIn("none"))).toBe(true);
  expect(await modelLoginMissing(signedIn("anthropic"), "openai")).toBe(true);
});

test("Esc through real Local auth returns to setup without saving or exiting", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-onboarding-back-"));
  const path = join(root, "onboarding.json");
  const input = new PassThrough();
  let questions = 0;
  let dispatched = 0;
  let back = false;
  let escaped = false;
  const credentialPath = join(root, "credentials.json");
  try {
    const opened = await runOnboarding({
      interactive: true,
      yes: false,
      path,
      input,
      subscriptions,
      write: (text) => {
        if (!escaped && text.includes("Enter OpenAI API key")) {
          escaped = true;
          queueMicrotask(() => input.write("\u001b"));
        }
        if (
          text.includes("How should fungi reach a model?") &&
          (questions === 0 || back)
        ) {
          back = false;
          questions++;
          queueMicrotask(() =>
            input.write(
              questions === 1
                ? "\u001b[B\u001b[B\r"
                : "\u001b[B\u001b[B\u001b[B\r",
            ),
          );
        }
      },
      signIn: async (door, cli) => {
        dispatched++;
        expect(door).toBe("api_key");
        expect(await hasOnboarding(path)).toBe(false);
        try {
          await runLocalAuthCli(
            ["login", "--provider", "openai", "--auth-type", "api_key"],
            {
              credentialPath,
              interaction: linearAuthInteraction(true, cli),
            },
          );
        } catch (cause) {
          back = true;
          throw cause;
        }
      },
    });
    expect(opened).toBe(true);
    expect(questions).toBe(2);
    expect(dispatched).toBe(1);
    expect(escaped).toBe(true);
    expect(
      await (await openPrivateModels(credentialPath)).checkAuth("openai"),
    ).toBeUndefined();
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
      door: "later",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Ctrl-C through real Local auth quits setup without recording a choice", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-setup-interrupt-")),
    path = join(root, "onboarding.json"),
    credentialPath = join(root, "credentials.json");
  const input = new PassThrough();
  let sentDoor = false,
    sentInterrupt = false,
    text = "",
    calls = 0;
  try {
    const opened = await runOnboarding({
      interactive: true,
      yes: false,
      path,
      input,
      subscriptions,
      write: (chunk) => {
        text += chunk;
        if (!sentDoor && chunk.includes("How should fungi reach a model?")) {
          sentDoor = true;
          queueMicrotask(() => input.write("\u001b[B\u001b[B\r"));
        }
        if (!sentInterrupt && chunk.includes("Enter OpenAI API key")) {
          sentInterrupt = true;
          queueMicrotask(() => input.write("\u0003"));
        }
      },
      signIn: async (door, cli) => {
        calls++;
        expect(door).toBe("api_key");
        await runLocalAuthCli(
          ["login", "--provider", "openai", "--auth-type", "api_key"],
          { credentialPath, interaction: linearAuthInteraction(true, cli) },
        );
      },
    });
    expect(opened).toBe(false);
    expect(calls).toBe(1);
    expect(sentInterrupt).toBe(true);
    expect(await hasOnboarding(path)).toBe(false);
    expect(text).toContain("Setup not finished. Run fungi to continue.");
    expect(text).not.toContain("Cancelled");
    expect(
      await (await openPrivateModels(credentialPath)).checkAuth("openai"),
    ).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an interrupt arriving as sign-in completes cannot save a setup choice", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-setup-signal-")),
    path = join(root, "onboarding.json"),
    input = new PassThrough(),
    signals = new EventEmitter();
  let sent = false,
    text = "";
  try {
    const opened = await runOnboarding({
      interactive: true,
      yes: false,
      path,
      input,
      signals,
      subscriptions,
      write: (chunk) => {
        text += chunk;
        if (!sent && chunk.includes("How should fungi reach a model?")) {
          sent = true;
          queueMicrotask(() => input.write("\r"));
        }
      },
      signIn: () => {
        signals.emit("SIGINT");
        return Promise.resolve();
      },
    });
    expect(opened).toBe(false);
    expect(await hasOnboarding(path)).toBe(false);
    expect(text).toContain("Setup not finished. Run fungi to continue.");
    expect(signals.listenerCount("SIGINT")).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const refused = new AppError("private detail", {
  code: "HOST_FAILURE",
  retryable: false,
  reason: "internal",
  ref: "sign-in-123",
});
for (const [failure, expected] of [
  [null, "The sign-in service did not answer."],
  [new TypeError("fetch failed"), "Could not reach the sign-in service."],
  [new DOMException("private detail", "TimeoutError"), "Sign-in timed out."],
  [refused, describeAppError(refused).message],
] as const)
  test("sign-in explains the retry: " + expected, async () => {
    const root = await mkdtemp(join(tmpdir(), "fungi-onboarding-"));
    const terminal = keys(["\r"]);
    try {
      await runOnboarding({
        interactive: true,
        yes: false,
        path: join(root, "onboarding.json"),
        input: terminal.input,
        write: (text) => {
          terminal.write(text);
        },
        subscriptions,
        signIn: () => {
          setTimeout(
            () => terminal.input.write("\u001B[B\u001B[B\u001B[B\r"),
            20,
          );
          return mock<() => Promise<void>>().mockRejectedValue(failure)();
        },
      });
      const screen = stripVTControlCharacters(terminal.output()).replace(
        /\n│ +/gu,
        " ",
      );
      expect(screen).toContain(expected);
      expect(screen).not.toContain("private detail");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
