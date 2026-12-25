import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import type { SessionMessage } from "@fungi.computer/session-wire";
import { localAccountOwner } from "@fungi.computer/truffle/login";
import { createWhistle } from "@fungi.computer/whistle";
import { TuiFrame } from "../src/frame.js";
import { createTuiFixture } from "./fixture.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";

const reply: SessionMessage = {
  id: "reply",
  commandId: null,
  sequence: 1,
  value: {
    role: "assistant",
    api: "openai-responses",
    provider: "openai",
    model: "gpt-6.2-sol",
    content: [{ type: "text", text: "Reply" }],
    stopReason: "stop",
    timestamp: 1,
    usage: {
      input: 10_000,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 10_000,
      cost: {
        input: 14.2,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 14.2,
      },
    },
  },
};

test("/usage prices no chat that the person's ChatGPT subscription covers", async () => {
  const fixture = createTuiFixture({ messages: [reply] });
  const query = createQueryClient();
  const commands = createWhistle();
  const setup = await testRender(
    <QueryClientProvider client={query}>
      <TuiFrame
        session={fixture.session}
        commands={commands}
        initialTheme="mocha"
        modelSource={{
          identity: "usage-fixture",
          account: {
            owner: {
              ...localAccountOwner(
                {
                  auth: () =>
                    Promise.resolve({ kind: "status", providers: [] }),
                },
                () => [],
              ),
              access: () =>
                Promise.resolve([
                  {
                    providerId: "openai",
                    providerName: "OpenAI",
                    type: "oauth",
                    allowance: {
                      asOf: Date.now(),
                      windows: [
                        {
                          minutes: 300,
                          usedPercent: 42,
                          resetAt: Date.now() + 60_000,
                        },
                      ],
                    },
                  },
                ]),
              credit: () => Promise.resolve("Fungi credit: $4.20 left."),
            },
            host: "local",
            scope: "user",
            policy: { loginAllowed: () => true },
          },
          models: () => Promise.resolve({ models: [], failures: [] }),
          effectiveModel: () =>
            Promise.resolve({
              agentName: "Shiitake",
              providerId: "openai",
              providerName: "OpenAI",
              modelId: "gpt-6.2-sol",
              modelName: "Sol",
              credential: { kind: "oauth", source: "OpenAI login" },
              label: "Shiitake",
            }),
          modelPreference: {
            read: () => Promise.resolve(null),
            set: () => Promise.resolve(),
          },
        }}
      />
    </QueryClientProvider>,
    { width: 120, height: 30 },
  );
  try {
    await waitForFrame(setup, (frame) => frame.includes("Reply"));
    await act(async () => {
      await setup.mockInput.typeText("/usage");
    });
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEnter();
    });
    const frame = await waitForFrame(setup, (value) =>
      value.includes("covered by your OpenAI"),
    );
    expect(frame).toContain("OpenAI: 42% of the 5-hour limit used, resets ");
    expect(frame).toContain("Fungi credit: $4.20 left.");
    expect(frame).not.toContain("$14.20");
  } finally {
    await destroyTestRenderer(setup);
    commands.close();
    query.clear();
    await fixture.waitForClose();
  }
});
