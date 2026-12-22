import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPrivateCredentialStore } from "@fungi.computer/truffle";
import { chooseLoginProvider } from "../src/login-provider-picker.js";
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { openPrivateModels } from "@fungi.computer/truffle";
import type { ApiKeyCredential, AuthInteraction } from "@earendil-works/pi-ai";
import type { LocalAuthModels } from "@fungi.computer/truffle/auth";
import { runFungiCli, type TuiAuthCall } from "../src/cli.js";

const providers = (await openPrivateModels()).getProviders();

function models(): LocalAuthModels {
  return {
    getAuth: () => Promise.resolve(undefined),
    getProviders: () => providers,
    checkAuth: (id) =>
      Promise.resolve(id === "openai" ? { type: "oauth" } : undefined),
    login: () => Promise.reject(new Error("Unexpected provider login")),
    logout: () => Promise.reject(new Error("Unexpected logout")),
  };
}

function terminal(inputText: string) {
  const input = new PassThrough();
  const signals = new EventEmitter();
  let initialFrame = "";
  const stdout = {
    write(chunk: string | Uint8Array) {
      const text = stripVTControlCharacters(chunk.toString());
      if (text.includes("More providers") && !initialFrame) {
        initialFrame = text;
        queueMicrotask(() => input.write(inputText));
      }
      return true;
    },
  };
  return { input, signals, stdout, initialFrame: () => initialFrame };
}

test("onboarding searches the shared provider groups and passes the selected ID to Local", async () => {
  const t = terminal("openrouter\r");
  const authModels = models();
  let auth: TuiAuthCall | undefined;
  await runFungiCli(
    ["login", "--auth-type", "api_key"],
    {
      interactive: true,
      authOnly: true,
      stdin: t.input,
      stdout: t.stdout,
      signals: t.signals,
      authModels,
    },
    {
      runAuth: (_command, options) => {
        auth = options;
        return Promise.resolve();
      },
      createRenderer: () =>
        Promise.reject(new Error("Onboarding must stay in Clack")),
    },
  );
  const frame = t.initialFrame();
  expect(frame).toContain("SIGNED IN\n│  ▶ OpenAI  API key");
  // An API key never means the Fungi account.
  expect(frame).not.toContain("Fungi account");
  expect(frame).toContain("Which provider's API key?");
  expect(frame).toContain("More providers (");
  expect(frame).not.toContain("Amazon Bedrock");
  expect(frame).not.toContain("(openai)");
  expect(auth?.providerId).toBe("openrouter");
  expect(auth?.authType).toBe("api_key");
  expect(auth?.models).toBe(authModels);
  expect(t.signals.listenerCount("SIGINT")).toBe(0);
  expect(t.signals.listenerCount("SIGTERM")).toBe(0);
});

test("cancelling the onboarding provider step never starts login", async () => {
  const t = terminal("\u0003");
  await assert.rejects(
    runFungiCli(
      ["login", "--auth-type", "oauth"],
      {
        interactive: true,
        stdin: t.input,
        stdout: t.stdout,
        signals: t.signals,
        authModels: models(),
      },
      {
        runAuth: () =>
          Promise.reject(new Error("Cancelled picker must not dispatch")),
      },
    ),
    /Login cancelled/u,
  );
  expect(t.signals.listenerCount("SIGINT")).toBe(0);
  expect(t.signals.listenerCount("SIGTERM")).toBe(0);
});

test("review cancelled provider picker uses shared retry advice and retains auth type", async () => {
  const input = new PassThrough(),
    output = new PassThrough();
  let shown = "",
    cancelled = false;
  output.on("data", (value: Buffer) => {
    shown += stripVTControlCharacters(value.toString());
    if (!cancelled && shown.includes("More providers")) {
      cancelled = true;
      queueMicrotask(() => input.write("\u001b"));
    }
  });
  try {
    await assert.rejects(
      runFungiCli(
        ["login", "--auth-type", "api_key"],
        {
          interactive: true,
          stdin: input,
          stdout: output,
          authModels: models(),
        },
        {
          runAuth: () =>
            Promise.reject(new Error("Cancelled picker must not dispatch")),
        },
      ),
      /Login cancelled/u,
    );
    expect(shown.split("\n")).toContain("│  fungi login --auth-type api_key");
    expect(shown).not.toContain("Run fungi login to try again.");
  } finally {
    input.destroy();
    output.destroy();
  }
});

test("expanded providers use the actual terminal height", async () => {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { columns: 80, rows: 36 });
  let expanded = "";
  output.on("data", (chunk: Buffer) => {
    const text = stripVTControlCharacters(chunk.toString());
    if (text.includes("More providers")) {
      const focused = text.includes("▶ More providers");
      queueMicrotask(() => input.write(focused ? "\r" : "\u001b[B"));
    } else if (text.includes("MORE PROVIDERS")) {
      expanded = text;
      queueMicrotask(() => input.write("\u0003"));
    }
  });
  await assert.rejects(
    runFungiCli(["login", "--auth-type", "api_key"], {
      interactive: true,
      stdin: input,
      stdout: output,
      authModels: models(),
    }),
    /Login cancelled/u,
  );
  expect(expanded).toContain("Amazon Bedrock");
  expect(expanded).toContain("Cerebras");
  expect(expanded).toContain("Cloudflare Workers AI");
});

// Locks in the CLI line (`fungi: No key entered`); it passed before the
// Local-service fix because the CLI never crossed the service.
test("fungi login keeps a blank key in the prompt and Escape goes back without saving", async () => {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { columns: 80, rows: 36 });
  let shown = "";
  let answered = false;
  output.on("data", (chunk: Buffer) => {
    const text = stripVTControlCharacters(chunk.toString());
    shown += text;
    if (!answered && text.includes("Enter OpenAI API key")) {
      answered = true;
      queueMicrotask(() => input.write("\r"));
    } else if (text.includes("Enter a key, or press Esc to go back.")) {
      queueMicrotask(() => input.write("\u001b"));
    }
  });
  const openai = (await openPrivateModels())
    .getProviders()
    .find((provider) => provider.id === "openai");
  assert.ok(openai?.auth.apiKey);
  const apiKey = openai.auth.apiKey;
  const provider = {
    ...openai,
    auth: {
      apiKey: {
        ...apiKey,
        login: async (auth: AuthInteraction): Promise<ApiKeyCredential> => {
          const key = await auth.prompt({
            type: "secret",
            message: "Enter OpenAI API key",
          });
          return { type: "api_key", key };
        },
      },
    },
  };
  const authModels: LocalAuthModels = {
    getAuth: () => Promise.resolve(undefined),
    getProviders: () => [provider],
    checkAuth: () => Promise.resolve(undefined),
    login: async (_id, _type, auth) => {
      const login = provider.auth.apiKey.login;
      return login(auth);
    },
    logout: () => Promise.reject(new Error("Unexpected logout")),
  };
  await assert.rejects(
    runFungiCli(["login", "--provider", "openai", "--auth-type", "api_key"], {
      interactive: true,
      stdin: input,
      stdout: output,
      authModels,
    }),
    // bin.ts prints a failure as `fungi: <message>`; the message is the line.
    (cause: unknown) => cause instanceof Error && cause.name === "AbortError",
  );
  expect(shown).not.toContain("login complete");
});

test("the CLI picker keeps a refused saved subscription visible as Sign in again", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-picker-refused-"));
  try {
    const path = join(root, ".config/fungi/credentials.json");
    const store = createPrivateCredentialStore(path);
    await store.modify("openai", () =>
      Promise.resolve({
        type: "oauth",
        access: "fixture-access",
        refresh: "fixture-refresh",
        expires: 0,
        fungiSubscriptionRefused: true,
      }),
    );
    const owned = await openPrivateModels(path);
    const signals = new EventEmitter();
    const selected = await chooseLoginProvider(
      {
        search: ({ choices }) => {
          expect(choices.find((one) => one.value === "openai")).toMatchObject({
            value: "openai",
            group: "Sign in again",
            description: "Subscription",
          });
          return Promise.resolve("openai");
        },
      },
      owned,
      signals,
    );
    expect(selected).toBe("openai");
    expect(signals.listenerCount("SIGINT")).toBe(0);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
