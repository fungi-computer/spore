import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createPrivateCredentialStore,
  openPrivateModels,
} from "@fungi.computer/truffle";
import { localServiceReady } from "./fixtures/local-service-status.js";
import { expect, test, spyOn } from "bun:test";
import type { PrivateLocalServiceStatus } from "@fungi.computer/truffle";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { runDoctor } from "../src/doctor.js";

// The live decoder, fault latch and redaction are proven at their owner in
// runtimes/local; doctor consumes the public startup probe contract.
test("doctor prints the current FAILED code/since after the startup probe", async () => {
  const since = new Date().toISOString();
  const status: PrivateLocalServiceStatus = {
    protocol: 7,
    serviceId: "fixture-service",
    pid: process.pid,
    version: "source",
    baseUrl: "http://127.0.0.1:12345",
    diagnostics: { state: "failed", code: "sink-write-failed", since },
  };
  let reads = 0;
  let output = "";
  await runDoctor({
    sandbox: () => undefined,
    interactive: true,
    inPane: true,
    localServiceStart: () => {
      reads++;
      return Promise.resolve(status);
    },
    fungiAccount: () => Promise.resolve(undefined),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    connect: () => Promise.resolve(true),
    version: "fixture",
    write: (text) => {
      output += text;
    },
  });
  expect(output).toContain(`FAILED sink-write-failed since ${since}`);
  expect(reads).toBe(1);
  expect(output).not.toMatch(/[│◇◆]/u);
});

test("doctor says why the sandbox cannot start here and what would fix it", async () => {
  let output = "";
  await runDoctor({
    sandbox: () => ({
      kind: "unsupported",
      message: "The OS sandbox needs glibc 2.35 or newer.",
    }),
    localServiceStart: () => Promise.resolve(localServiceReady),
    fungiAccount: () => Promise.resolve(undefined),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    inPane: true,
    connect: () => Promise.resolve(true),
    version: "fixture",
    write: (text) => {
      output += text;
    },
  });
  expect(output.replaceAll(/\s+/gu, " ")).toContain(
    "SETUP Sandbox: The sandbox couldn't start here (The OS sandbox needs glibc 2.35 or newer), so commands run with full access to this computer. To get the sandbox, run fungi on macOS or on Linux with glibc 2.35 or newer.",
  );
});

test("doctor fails with the reason an enrolled machine is off its Team", async () => {
  let output = "";
  const sentence =
    "This computer is linked to another member of Crew. Ask them to run fungi login on it, or run fungi logout to remove their link.";
  const passed = await runDoctor({
    sandbox: () => undefined,
    localServiceStart: () => Promise.resolve(localServiceReady),
    fungiAccount: () => Promise.resolve(undefined),
    machineSignIn: () => Promise.resolve(sentence),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    connect: () => Promise.resolve(true),
    version: "fixture",
    write: (text) => {
      output += text;
    },
  });
  expect(passed).toBe(false);
  expect(output.replace(/\s+/g, " ")).toContain(sentence);
});

test("doctor gives a retry command when the network request fails", async () => {
  let output = "";
  const passed = await runDoctor({
    sandbox: () => undefined,
    localServiceStart: () => Promise.resolve(localServiceReady),
    fungiAccount: () => Promise.resolve(undefined),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    connect: () => Promise.reject(new TypeError("fetch failed")),
    version: "fixture",
    write: (text) => {
      output += text;
    },
  });
  expect(passed).toBe(false);
  expect(output).toContain(
    "Check your network connection, then run fungi doctor.",
  );
  expect(output).not.toContain("TypeError");
  expect(output).toContain("PASS version:");
});

for (const providerId of ["openai", "anthropic"]) {
  test(`doctor reports ${providerId} as saved without claiming provider readiness`, async () => {
    let output = "";
    const passed = await runDoctor({
      sandbox: () => undefined,
      localServiceStart: () => Promise.resolve(localServiceReady),
      fungiAccount: () => Promise.resolve(undefined),
      models: {
        getAuth: () => Promise.resolve(undefined),
        getProviders: () => [],
        checkAuth: (id) =>
          Promise.resolve(id === providerId ? { type: "oauth" } : undefined),
        login: () => Promise.reject(new Error("unused")),
        logout: () => Promise.resolve(),
      },
      connect: () => Promise.resolve(true),
      version: "fixture",
      write: (text) => {
        output += text;
      },
    });
    expect(passed).toBe(true);
    expect(output).toContain(
      "Saved subscription sign-in; not checked with provider",
    );
    expect(output).not.toContain("subscription ready");
    expect(output).not.toContain("run fungi login");
    expect(output).toContain(
      "Next: run fungi; your saved subscription will be checked when a turn starts.",
    );
  });
}

for (const status of [200, 401, 403]) {
  test(`doctor checks the effective OpenAI API key over HTTP ${String(status)}`, async () => {
    let output = "";
    const request = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        () => Promise.resolve(new Response(null, { status })),
        globalThis.fetch,
      ),
    );
    try {
      const passed = await runDoctor({
        sandbox: () => undefined,
        localServiceStart: () => Promise.resolve(localServiceReady),
        fungiAccount: () => Promise.resolve(undefined),
        models: {
          getProviders: () => [openaiProvider()],
          getAuth: () => Promise.resolve({ auth: { apiKey: "synthetic-key" } }),
          checkAuth: (id) =>
            Promise.resolve(id === "openai" ? { type: "api_key" } : undefined),
          login: () => Promise.reject(new Error("unused")),
          logout: () => Promise.resolve(),
        },
        connect: () => Promise.resolve(true),
        version: "fixture",
        write: (text) => {
          output += text;
        },
      });
      expect(request).toHaveBeenCalledTimes(1);
      expect(passed).toBe(status !== 401);
      expect(output).not.toContain("synthetic-key");
      expect(output).not.toContain("PASS ChatGPT");
      expect(output).toContain(
        status === 200
          ? "PASS OpenAI: API key verified"
          : status === 401
            ? "FAIL OpenAI: OpenAI rejected this API key (HTTP 401)"
            : "PASS OpenAI: Limited API key; Models access not verified (HTTP 403)",
      );
      if (status === 403) expect(output).not.toContain("rejected this API key");
    } finally {
      request.mockRestore();
    }
  });
}

test("doctor reports the real service startup refusal", async () => {
  let output = "";
  const passed = await runDoctor({
    sandbox: () => undefined,
    localServiceStart: () =>
      Promise.reject(
        new Error(
          "XDG_RUNTIME_DIR must be a private directory owned by this user.",
        ),
      ),
    fungiAccount: () => Promise.resolve(undefined),
    models: {
      getProviders: () => [],
      getAuth: () => Promise.resolve(undefined),
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    connect: () => Promise.resolve(true),
    version: "fixture",
    write: (text) => {
      output += text;
    },
  });
  expect(passed).toBe(false);
  expect(output).toContain(
    "FAIL Local service: XDG_RUNTIME_DIR must be a private directory owned by this user.",
  );
  expect(output).not.toContain("Not running yet");
});

test("doctor always requests the non-replacing service probe", async () => {
  let requested: Parameters<
    import("@fungi.computer/truffle").PrivateLocalServiceManager["start"]
  >[0];
  let output = "";
  await runDoctor({
    sandbox: () => undefined,
    localServiceStart: (options) => {
      requested = options;
      return Promise.resolve({
        ...localServiceReady,
        version: "older-running-build",
      });
    },
    fungiAccount: () => Promise.resolve(undefined),
    models: {
      getAuth: () => Promise.resolve(undefined),
      getProviders: () => [],
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("unused")),
      logout: () => Promise.resolve(),
    },
    connect: () => Promise.resolve(true),
    version: "fixture",
    write: (text) => {
      output += text;
    },
  });
  expect(requested).toEqual({ replaceRunning: false });
  expect(output).toContain(
    "PASS Local diagnostics: ACTIVE · build older-runnin",
  );
});

test("doctor names a known-refused subscription without refreshing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "fungi-doctor-refused-"));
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
    const models = await openPrivateModels(path);
    const refresh = spyOn(models, "getAuth");
    let output = "";
    try {
      const passed = await runDoctor({
        sandbox: () => undefined,
        models,
        localServiceStart: () => Promise.resolve(localServiceReady),
        fungiAccount: () => Promise.resolve(undefined),
        connect: () => Promise.resolve(true),
        version: "fixture",
        inPane: true,
        write: (text) => {
          output += text;
        },
      });
      expect(passed).toBe(false);
      expect(output).toContain("FAIL ChatGPT: Sign in again. Run /login.");
      expect(output).not.toContain("subscription ready");
      expect(output).not.toContain("Ready. Send a message");
      expect(output).not.toContain("fixture-refresh");
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      refresh.mockRestore();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
