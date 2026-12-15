import { expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import type { ParakeetSession } from "@fungi.computer/parakeet/headless";
import { TuiFrame } from "../src/frame.js";
import { createTuiFixture } from "./fixture.js";
import { waitForFrame, pressDecodedKey } from "./native-readiness.js";
import { captureFrame } from "./frame-capture.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";

for (const theme of ["mocha", "latte"] as const) {
  for (const width of [80, 120]) {
    test(`a failed turn keeps one inline cause after its attention toast is dismissed (${theme}, ${String(width)})`, async () => {
      const cause = "OpenAI rejected the API key (HTTP 401).";
      const fixture = createTuiFixture({
        messages: [
          {
            id: "question",
            commandId: "failed-turn",
            sequence: 1,
            value: {
              role: "user",
              content: "Keep my whole message visible while the reply fails.",
              timestamp: 1,
            },
          },
          {
            id: "failure-reply",
            commandId: "failed-turn",
            sequence: 2,
            value: {
              ...fauxAssistantMessage(cause),
              stopReason: "error",
              errorMessage: cause,
            },
          },
        ],
      });
      const terminal = {
        commandId: "failed-turn",
        sequence: 1,
        outcome: "failed" as const,
        diagnostic: cause,
      };
      const session: ParakeetSession = {
        ...fixture.session,
        read: async (input) => ({
          ...(await fixture.session.read(input)),
          terminals: [terminal],
        }),
        watch: async (input) => {
          const watch = await fixture.session.watch(input);
          return {
            ...watch,
            snapshot: { ...watch.snapshot, terminals: [terminal] },
          };
        },
      };
      const query = createQueryClient();
      const commands = createWhistle();
      const setup = await testRender(
        <QueryClientProvider client={query}>
          <TuiFrame
            session={session}
            commands={commands}
            initialTheme={theme}
          />
        </QueryClientProvider>,
        { width, height: 24 },
      );
      try {
        const frame = await waitForFrame(setup, (value) =>
          value.includes("/login · sign in again"),
        );
        await captureFrame(
          setup,
          process.env.TUI_FTUX_CAPTURE_DIR,
          `failure-before-${theme}-${String(width)}`,
        );
        expect(frame.split(cause)).toHaveLength(2);
        expect(frame).toContain("Reply failed");
        expect(frame).toContain(
          "Keep my whole message visible while the reply fails.",
        );
        expect(frame).not.toContain("Stopped:");
        expect(frame).not.toContain("/continue");
        await pressDecodedKey(setup, () => {
          setup.mockInput.pressEscape();
        });
        const dismissed = await waitForFrame(
          setup,
          (value) =>
            !value.includes("Reply failed") && value.includes("Ask anything"),
        );
        await captureFrame(
          setup,
          process.env.TUI_FTUX_CAPTURE_DIR,
          `failure-dismissed-${theme}-${String(width)}`,
        );
        expect(dismissed).toContain(cause);
        expect(dismissed).toContain("/login · sign in again");
        expect(dismissed).toContain("Ask anything");
        const recovery = commands
          .snapshot()
          .slash.filter(
            (row) => row.alias === "retry" || row.alias === "continue",
          );
        expect(
          recovery.every((row) => row.availability.status === "unavailable"),
        ).toBe(true);
      } finally {
        await destroyTestRenderer(setup);
        commands.close();
        query.clear();
      }
    });
  }
}

test("unknown command errors float over a stable composer and consume the command", async () => {
  const fixture = createTuiFixture();
  const query = createQueryClient();
  const commands = createWhistle();
  const setup = await testRender(
    <QueryClientProvider client={query}>
      <TuiFrame session={fixture.session} commands={commands} />
    </QueryClientProvider>,
    { width: 120, height: 40 },
  );
  try {
    const before = await waitForFrame(setup, (frame) =>
      frame.includes("Ask anything"),
    );
    const composerRow = before
      .split("\n")
      .findIndex((line) => line.includes("Ask anything"));
    await act(async () => {
      await setup.mockInput.typeText("/settings");
      setup.mockInput.pressEnter();
    });
    const frame = await waitForFrame(setup, (value) =>
      value.includes("Unsupported command"),
    );
    expect(
      frame.split("\n").findIndex((line) => line.includes("Ask anything")),
    ).toBe(composerRow);
    expect(frame).not.toContain("› /settings");
    expect(frame.match(/\/settings/gu)).toHaveLength(1);
    expect(
      frame
        .split("\n")
        .findIndex((line) => line.includes("Unsupported command")),
    ).toBeLessThan(8);
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEscape();
    });
    await waitForFrame(
      setup,
      (value) => !value.includes("Unsupported command"),
    );
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEscape();
    });
    expect(setup.captureCharFrame()).not.toContain("No running turns");
  } finally {
    await destroyTestRenderer(setup);
    commands.close();
    query.clear();
  }
});

test("a failed turn keeps one inline cause even without an assistant message", async () => {
  const cause = "No signed-in model provider is available.";
  const fixture = createTuiFixture();
  const terminal = {
    commandId: "no-model",
    sequence: 1,
    outcome: "failed" as const,
    diagnostic: cause,
  };
  const session: ParakeetSession = {
    ...fixture.session,
    read: async (input) => ({
      ...(await fixture.session.read(input)),
      terminals: [terminal],
    }),
    watch: async (input) => {
      const watch = await fixture.session.watch(input);
      return {
        ...watch,
        snapshot: { ...watch.snapshot, terminals: [terminal] },
      };
    },
  };
  const client = createQueryClient();
  const commands = createWhistle();
  const setup = await testRender(
    <QueryClientProvider client={client}>
      <TuiFrame session={session} commands={commands} />
    </QueryClientProvider>,
    { width: 80, height: 24 },
  );
  try {
    const frame = await waitForFrame(setup, (frame) => frame.includes(cause));
    expect(frame.split(cause)).toHaveLength(2);
    expect(frame).toContain("/login · connect a model");
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEscape();
    });
    const after = await waitForFrame(
      setup,
      (frame) => !frame.includes("Reply failed"),
    );
    expect(after).toContain(cause);
    expect(after).toContain("/login · connect a model");
  } finally {
    await destroyTestRenderer(setup);
    commands.close();
    client.clear();
  }
});
