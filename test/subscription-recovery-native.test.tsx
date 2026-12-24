import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { act, type ComponentProps } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { contributeAccountCommands } from "@fungi.computer/parakeet/headless";
import { idleActivity } from "@fungi.computer/parakeet-testing";
import { normalizeContext, type OAuthCredential } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  createPrivateCredentialStore,
  openPrivateModels,
} from "@fungi.computer/truffle";
import { localAccountOwner } from "@fungi.computer/truffle/login";
import { runLocalAuthCli } from "@fungi.computer/truffle/auth";
import { createPrivateLocalModelSource } from "../../../runtimes/local/dist/private-local-runtime-host.js";
import { refreshingModelAccount } from "../src/button/model-query.js";
import { TuiFrame } from "../src/frame.js";
import { Landing } from "../src/landing.js";
import { readLandingSummary } from "../src/landing-summary.js";
import { HostColorsContext } from "../src/button/dialog-surface.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";
import { ToastProvider } from "../src/button/toast.js";
import {
  createDesignTuiFixture,
  representativeDesignSnapshot,
} from "./design-fixture.js";
import { captureFrame } from "./frame-capture.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { waitForFrame, pressDecodedKey } from "./native-readiness.js";

function ThemedLanding(props: ComponentProps<typeof Landing>) {
  const { colors } = useTerminalTheme("mocha");
  return (
    <HostColorsContext.Provider value={colors}>
      <ToastProvider>
        <Landing {...props} />
      </ToastProvider>
    </HostColorsContext.Provider>
  );
}

for (const view of [
  "landing",
  "model",
  "account",
  "account-selected",
  "refused-turn",
] as const) {
  test(`known subscription refusal stays visible in the native ${view} view`, async () => {
    const root = await mkdtemp(join(tmpdir(), "fungi-subscription-native-"));
    const previousHome = process.env.HOME;
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const originalFetch = globalThis.fetch;
    process.env.HOME = root;
    process.env.XDG_CONFIG_HOME = join(root, ".config");
    const path = join(root, ".config/fungi/credentials.json");
    const store = createPrivateCredentialStore(path);
    // Synthetic identity, never an account or a usable access token.
    const access = `e30.${Buffer.from(JSON.stringify({ iss: "https://auth.openai.com", sub: "fixture-person" })).toString("base64url")}.fixture`;
    const credential: OAuthCredential = {
      type: "oauth",
      access,
      refresh: "fixture-refresh",
      expires: Date.now() + 3_600_000,
      clientId: "oaiapp_fixture",
    };
    if (view !== "refused-turn") credential.fungiSubscriptionRefused = true;
    await store.modify("openai", () => Promise.resolve(credential));
    const fake = fauxProvider({
      provider: "openai",
      models: [{ id: "refresh-test", name: "Fixture model" }],
    });
    const models = await openPrivateModels(path, {
      providers: [
        { ...fake.provider, name: "OpenAI", auth: openaiProvider().auth },
      ],
    });
    const source = createPrivateLocalModelSource(
      models,
      "openai",
      "refresh-test",
      `native-${view}`,
    );
    const signal = new AbortController().signal;
    const query = createQueryClient();
    const commands = createWhistle();
    const localOwner = localAccountOwner(
      {
        auth: async (request, interaction) => {
          if (request.command === "login") {
            expect(request.provider).toBe("openai");
            expect(request.authType).toBe("oauth");
            await interaction.prompt({
              type: "text",
              message: "Paste the sign-in code from OpenAI",
            });
            await store.modify("openai", () =>
              Promise.resolve({
                ...credential,
                expires: Date.now() + 3_600_000,
              }),
            );
            return { kind: "completed" };
          }
          if (request.command !== "status")
            return Promise.reject(
              new Error("The capture must not change saved accounts"),
            );
          return runLocalAuthCli(["status"], {
            models,
            savedOnly: request.savedOnly === true,
            saved: () => store.list(),
            output: new PassThrough(),
          });
        },
      },
      () => models.getProviders(),
    );
    const owner = refreshingModelAccount(localOwner, query);
    contributeAccountCommands(commands, owner, {
      sourceId: "subscription-native",
      namespace: "account",
      host: "local",
      scope: "user",
      policy: { loginAllowed: () => true },
    });
    const output = process.env.TUI_SUBSCRIPTION_CAPTURE_DIR;
    if (output) await mkdir(output, { recursive: true });
    let diagnostic: string | null = null;
    let turn: Awaited<ReturnType<typeof source.acquire>> | undefined;
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      if (view === "refused-turn") {
        turn = await source.acquire({
          sessionId: "native",
          preference: null,
          signal,
        });
        await store.modify("openai", (current) =>
          Promise.resolve(
            current?.type === "oauth" ? { ...current, expires: 0 } : undefined,
          ),
        );
        globalThis.fetch = Object.assign(
          () =>
            Promise.resolve(
              Response.json(
                {
                  error: "invalid_grant",
                  error_description: "private fixture body",
                },
                { status: 400 },
              ),
            ),
          originalFetch,
        );
        if (!turn.stream) throw new Error("Missing fixture stream");
        const events = await turn.stream(
          turn.model,
          normalizeContext({ messages: [] }),
          { signal },
        );
        diagnostic = (await events.result()).errorMessage ?? null;
      }
      const fixture = createDesignTuiFixture({
        snapshot: {
          ...representativeDesignSnapshot,
          messages: representativeDesignSnapshot.messages.slice(0, 1),
          activity: idleActivity,
          progress: null,
          extensions: {},
          terminals:
            diagnostic === null
              ? []
              : [
                  {
                    commandId: "design-request-layout",
                    sequence: 3,
                    outcome: "failed",
                    diagnostic,
                  },
                ],
        },
      });
      setup = await testRender(
        view === "landing" ? (
          <ThemedLanding
            sessions={[]}
            folder="/example/project"
            choose={() => undefined}
            loadSummary={(requestSignal) =>
              readLandingSummary(models, [], requestSignal, {
                credentialPath: path,
              })
            }
          />
        ) : (
          <QueryClientProvider client={query}>
            <TuiFrame
              commands={commands}
              session={fixture.session}
              initialTheme="mocha"
              modelSource={{
                identity: `native-${view}`,
                models: () =>
                  Promise.resolve({
                    failures: [],
                    models: [
                      {
                        providerId: "openai",
                        providerName: "OpenAI",
                        id: "refresh-test",
                        name: "Fixture model",
                        reasoning: [],
                      },
                    ],
                  }),
                effectiveModel: (requestSignal) =>
                  source.effective(null, requestSignal),
                modelPreference: {
                  read: () => Promise.resolve(null),
                  set: () => Promise.resolve(undefined),
                },
                account: {
                  owner,
                  host: "local",
                  scope: "user",
                  policy: { loginAllowed: () => true },
                },
              }}
            />
          </QueryClientProvider>
        ),
        { width: 120, height: 36 },
      );
      await waitForFrame(setup, (frame) =>
        view === "landing"
          ? frame.includes("refresh-test")
          : frame.includes("Ask anything"),
      );
      if (view === "refused-turn" && diagnostic !== null)
        await waitForFrame(setup, (frame) => frame.includes(diagnostic ?? ""));
      if (
        view === "model" ||
        view === "account" ||
        view === "account-selected"
      ) {
        await act(async () => {
          await setup?.mockInput.typeText(
            `/${view === "account-selected" ? "account" : view}`,
          );
        });
        await pressDecodedKey(setup, () => setup?.mockInput.pressEnter());
        await waitForFrame(
          setup,
          (frame) =>
            frame.includes(
              view === "model" ? "Choose a provider" : "Model accounts",
            ) && frame.includes("OpenAI"),
        );
      }
      if (view === "account-selected") {
        await pressDecodedKey(setup, () => setup?.mockInput.pressEnter());
        await waitForFrame(
          setup,
          (frame) =>
            frame.includes("Sign out of OpenAI?") ||
            frame.includes("Paste the sign-in code from OpenAI"),
        );
      }
      await captureFrame(setup, output, view);
      const frame = setup.captureCharFrame();
      if (view === "account-selected") {
        expect(frame).toContain("Paste the sign-in code from OpenAI");
        expect(frame).not.toContain("Sign out");
        await pressDecodedKey(setup, () => setup?.mockInput.pressEscape());
      } else if (view === "refused-turn") {
        expect(frame).toContain("Your OpenAI sign-in has expired.");
        expect(frame).toContain("/login");
        expect(frame).not.toContain("/retry");
        // Signing in makes the same instruction available again, once.
        void commands.execute(
          { namespace: "account", id: "login" },
          {
            origin: "slash",
            arguments: { providerId: "openai", method: "subscription" },
          },
        );
        await waitForFrame(setup, (value) =>
          value.includes("Paste the sign-in code from OpenAI"),
        );
        await act(async () => {
          await setup?.mockInput.typeText("fixture-code");
        });
        await pressDecodedKey(setup, () => setup?.mockInput.pressEnter());
        await waitForFrame(setup, (value) => value.includes("/retry"));
        expect(fixture.promptCalls()).toBe(0);
        await act(async () => {
          await setup?.mockInput.typeText("/retry");
        });
        await pressDecodedKey(setup, () => setup?.mockInput.pressEnter());
        await waitForFrame(setup, () => fixture.promptCalls() > 0);
        expect(fixture.promptCalls()).toBe(1);
      } else {
        expect(frame).toContain(
          view === "model" ? "SIGN IN AGAIN" : "Sign in again",
        );
        expect(frame).not.toContain("Signed in with");
        expect(frame).not.toContain("SIGNED IN");
        expect((await source.effective(null, signal)).credential).toMatchObject(
          { kind: "missing", source: "Sign in again" },
        );
        if (view === "landing") expect(frame).toContain("/login");
      }
    } catch (cause) {
      if (setup) await captureFrame(setup, output, view);
      throw cause;
    } finally {
      if (setup) await destroyTestRenderer(setup);
      await turn?.release();
      commands.close();
      query.clear();
      globalThis.fetch = originalFetch;
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
      await rm(root, { recursive: true });
    }
  });
}
