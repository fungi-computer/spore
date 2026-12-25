import {
  heldCreditReason,
  type SessionPendingPrompt,
  type SessionSnapshot,
} from "@fungi.computer/session-wire";
import {
  createWhistle,
  createWhistleKeymapAdapter,
} from "@fungi.computer/whistle";
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui";
import { CliRenderEvents } from "@opentui/core";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { expect, test } from "bun:test";
import process from "node:process";
import { act } from "react";
import { TuiFrame } from "../src/frame.js";
import {
  createDesignTuiFixture,
  longHistoryDesignSnapshot,
} from "./design-fixture.js";
import { captureFrame } from "./frame-capture.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";

const output = process.env.TUI_SEND_NOW_SHOTS;

const waiting = (
  commandId: string,
  text: string,
  delivery: "steer" | "followUp" = "steer",
): SessionPendingPrompt => ({
  commandId,
  requestId: `request-${commandId}`,
  text,
  delivery,
});

const working = (
  prompts: readonly SessionPendingPrompt[],
): SessionSnapshot => ({
  ...longHistoryDesignSnapshot,
  pending: { total: prompts.length, prompts, hasMore: false },
});

async function open(
  snapshot: SessionSnapshot,
  kitty: boolean,
  theme: "mocha" | "latte" = "mocha",
  width = 100,
) {
  const fixture = createDesignTuiFixture({ snapshot });
  const query = createQueryClient();
  const commands = createWhistle();
  const setup = await testRender(
    <QueryClientProvider client={query}>
      <TuiFrame
        session={fixture.session}
        commands={commands}
        initialTheme={theme}
      />
    </QueryClientProvider>,
    { width, height: 34, kittyKeyboard: kitty },
  );
  // The keys as the terminal application installs them.
  const nativeKeymap = createDefaultOpenTuiKeymap(setup.renderer);
  const keymap = createWhistleKeymapAdapter(
    {
      registerLayer: (layer) =>
        nativeKeymap.registerLayer({
          bindings: layer.bindings,
          commands: layer.commands.map((command) => ({
            ...command,
            enabled: () =>
              commands
                .snapshot()
                .bindings.find((row) => row.commandId === command.name)
                ?.availability.status === "available",
          })),
          target: setup.renderer.root,
          priority: 100,
        }),
    },
    commands,
    "keyboard",
  );
  // What a real terminal answers shortly after the program starts.
  await act(async () => {
    const capabilities = setRendererCapabilities(setup.renderer, {
      kitty_keyboard: kitty,
    });
    setup.renderer.emit(CliRenderEvents.CAPABILITIES, capabilities);
    await Promise.resolve();
  });
  await waitForFrame(setup, (frame) => frame.includes("Ask anything"));
  return {
    fixture,
    setup,
    close: async () => {
      keymap.cleanup();
      await destroyTestRenderer(setup);
      commands.close();
      query.clear();
    },
  };
}

test("the newest waiting message names the key, and Ctrl+Enter sends it now", async () => {
  const view = await open(
    working([
      waiting("older", "Use blue buttons"),
      waiting("newer", "And round corners"),
    ]),
    true,
  );
  try {
    await waitForFrame(view.setup, (frame) =>
      frame.includes("Ctrl+Enter sends it now · Up to edit"),
    );
    const lines = view.setup.captureCharFrame().split("\n");
    const newest = lines.findIndex((line) =>
      line.includes("And round corners"),
    );
    expect(lines[newest + 1]).toContain(
      "Will be read when the running command ends",
    );
    expect(lines[newest + 2]).toContain("Ctrl+Enter sends it now");
    expect(lines.filter((line) => line.includes("sends it now"))).toHaveLength(
      1,
    );
    await pressDecodedKey(view.setup, () => {
      view.setup.mockInput.pressEnter({ ctrl: true });
    });
    await waitForFrame(view.setup, (frame) => frame.includes("Sending now…"));
    expect(view.fixture.sendNowCalls()).toEqual(["newer"]);
  } finally {
    await view.close();
  }
});

test.each(["mocha", "latte"] as const)(
  "at 80 columns a message for the running command says when it is read, and the key fits below: %s",
  async (theme) => {
    const view = await open(
      working([
        waiting("steer", "Use blue buttons"),
        waiting("after", "Then write the notes", "followUp"),
      ]),
      true,
      theme,
      80,
    );
    try {
      await waitForFrame(view.setup, (frame) =>
        frame.includes("Will be read when the running command ends"),
      );
      const lines = view.setup.captureCharFrame().split("\n");
      const steer = lines.findIndex((line) =>
        line.includes("Use blue buttons"),
      );
      expect(lines[steer + 1]).toContain(
        "Will be read when the running command ends",
      );
      const after = lines.findIndex((line) =>
        line.includes("Then write the notes"),
      );
      expect(lines[after + 1]).toContain(
        "Ctrl+Enter sends it now · Up to edit",
      );
      await captureFrame(view.setup, output, `read-time-after-${theme}`);
    } finally {
      await view.close();
    }
    const newest = await open(
      working([waiting("steer", "Use blue buttons")]),
      true,
      theme,
      80,
    );
    try {
      await waitForFrame(newest.setup, (frame) =>
        frame.includes("Ctrl+Enter sends it now · Up to edit"),
      );
      expect(newest.setup.captureCharFrame()).toContain(
        "Will be read when the running command ends",
      );
      await captureFrame(newest.setup, output, `read-time-newest-${theme}`);
    } finally {
      await newest.close();
    }
  },
);

test("a terminal that reports Ctrl+Enter as Enter is offered Ctrl+S", async () => {
  const view = await open(
    working([waiting("queued", "Use blue buttons", "followUp")]),
    false,
  );
  try {
    await waitForFrame(view.setup, (frame) =>
      frame.includes("Ctrl+S sends it now · Up to edit"),
    );
    expect(view.setup.captureCharFrame()).not.toContain("Ctrl+Enter");
    await pressDecodedKey(view.setup, () => {
      view.setup.mockInput.pressKey("s", { ctrl: true });
    });
    await waitForFrame(view.setup, (frame) => frame.includes("Sending now…"));
    expect(view.fixture.sendNowCalls()).toEqual(["queued"]);
  } finally {
    await view.close();
  }
});

test("typed text goes first: it is sent and read now, and the waiting message stays", async () => {
  const view = await open(working([waiting("queued", "Use blue")]), true);
  try {
    await act(async () => {
      await view.setup.mockInput.typeText("Stop and look");
    });
    await pressDecodedKey(view.setup, () => {
      view.setup.mockInput.pressEnter({ ctrl: true });
    });
    await waitForFrame(
      view.setup,
      () => view.fixture.sendNowCalls().length > 0,
    );
    const sent = view.fixture.latestPrompt();
    expect(sent?.text).toBe("Stop and look");
    expect(view.fixture.sendNowCalls()).toEqual([
      `owner-${sent?.requestId ?? ""}`,
    ]);
  } finally {
    await view.close();
  }
});

test("nothing is offered while no message waits", async () => {
  const view = await open(working([]), true);
  try {
    expect(view.setup.captureCharFrame()).not.toContain("sends it now");
    await pressDecodedKey(view.setup, () => {
      view.setup.mockInput.pressEnter({ ctrl: true });
    });
    expect(view.fixture.sendNowCalls()).toEqual([]);
    expect(view.fixture.promptCalls()).toBe(0);
  } finally {
    await view.close();
  }
});

const history = longHistoryDesignSnapshot.messages;
const last = history.at(-1)?.sequence ?? 0;
const asked = history.at(-1)?.value.timestamp ?? 0;
const built = (sequence: number, text: string, continues?: true) => ({
  id: `build-${String(sequence)}`,
  commandId: "design-request-layout",
  sequence,
  ...(continues === true && { continues }),
  value: {
    role: "toolResult" as const,
    toolCallId: "design-call-render-narrow",
    toolName: "execute",
    content: [{ type: "text" as const, text }],
    isError: false,
    timestamp: asked + (continues === true ? 400 : 48_000),
  },
});
/** The person's message was read while the last command went on. */
const readMeanwhile = [
  ...history,
  built(last + 1, "This call is still running", true),
  {
    id: "read-now",
    commandId: "design-request-layout",
    sequence: last + 2,
    value: {
      role: "user" as const,
      content: "Use blue buttons",
      timestamp: asked + 500,
    },
  },
];

test("a command's later result shows at the command, above the message read meanwhile", async () => {
  const during = await open(
    { ...longHistoryDesignSnapshot, messages: readMeanwhile },
    true,
  );
  try {
    await waitForFrame(during.setup, (frame) =>
      frame.includes("Use blue buttons"),
    );
    expect(during.setup.captureCharFrame()).toContain("Running script");
    expect(during.setup.captureCharFrame()).not.toContain("still running");
    await captureFrame(during.setup, output, "late-1-goes-on");
  } finally {
    await during.close();
  }
  const after = await open(
    {
      ...longHistoryDesignSnapshot,
      messages: [...readMeanwhile, built(last + 3, "214 tests passed")],
    },
    true,
  );
  try {
    await waitForFrame(
      after.setup,
      (frame) =>
        frame.includes("Use blue buttons") && !frame.includes("Running script"),
    );
    const lines = after.setup.captureCharFrame().split("\n");
    const message = lines.findIndex((line) =>
      line.includes("Use blue buttons"),
    );
    expect(
      lines.findLastIndex((line) => line.includes("Ran script")),
    ).toBeLessThan(message);
    await captureFrame(after.setup, output, "late-2-finished");
  } finally {
    await after.close();
  }
});

test.each([
  ["credit-wait", 0, "Your message is kept and goes on by itself."],
  ["credit-wait-long", 61_000, "This can take up to 28 minutes."],
])(
  "a wait for credit says that the message is kept and how to end it: %s",
  async (shot, waited, says) => {
    const [refused] = longHistoryDesignSnapshot.messages.filter(
      ({ value }) => value.role === "assistant",
    );
    if (refused?.value.role !== "assistant") throw new Error("No reply to use");
    const view = await open(
      {
        ...longHistoryDesignSnapshot,
        activity: {
          ...longHistoryDesignSnapshot.activity,
          activeTool: null,
          retry: {
            attempt: 1,
            maxAttempts: 3,
            delayMs: 2_000,
            errorMessage: heldCreditReason,
            scheduledAt: Date.now() - waited,
            longestWaitMs: 1_680_000,
          },
        },
        messages: [
          ...longHistoryDesignSnapshot.messages,
          {
            id: "kept",
            commandId: "kept",
            sequence: last + 1,
            value: { role: "user", content: "Use blue buttons", timestamp: 1 },
          },
          {
            ...refused,
            id: "refused",
            sequence: last + 2,
            value: {
              ...refused.value,
              content: [],
              stopReason: "error",
              errorMessage: heldCreditReason,
            },
          },
        ],
      },
      true,
    );
    try {
      await waitForFrame(view.setup, (frame) =>
        frame.includes("Esc ends the wait."),
      );
      const frame = view.setup.captureCharFrame();
      expect(frame).toContain("Use blue buttons");
      expect(frame).toContain("● waiting for credit");
      expect(frame.replaceAll(/\s+/gu, " ")).toContain(says);
      expect(frame.match(/aiting for credit that/gu)).toHaveLength(1);
      await captureFrame(view.setup, output, shot);
    } finally {
      await view.close();
    }
  },
);

if (output !== undefined)
  test("captures the waiting message for review", async () => {
    for (const theme of ["mocha", "latte"] as const)
      for (const kitty of [true, false]) {
        const view = await open(
          working([
            waiting("older", "Use blue buttons"),
            waiting("newer", "And round corners, please"),
          ]),
          kitty,
          theme,
        );
        try {
          await waitForFrame(view.setup, (frame) =>
            frame.includes("sends it now"),
          );
          await captureFrame(
            view.setup,
            output,
            `${theme}-${kitty ? "ctrl-enter" : "ctrl-s"}`,
          );
        } finally {
          await view.close();
        }
      }
  });
