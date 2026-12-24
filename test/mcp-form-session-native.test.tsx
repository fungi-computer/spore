import { expect, test } from "bun:test";
import { act } from "react";
import { setTimeout as delay } from "node:timers/promises";
import { testRender } from "@opentui/react/test-utils";
import { createRoot } from "@opentui/react";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import {
  mcpFormApprovalContract,
  type McpFormAnswerResult,
} from "@fungi.computer/truffle";
import type { SessionExtensionSlots } from "@fungi.computer/session-wire";
import type { ParakeetSession } from "@fungi.computer/parakeet/headless";
import { type Json } from "@fungi.computer/session-wire/extensions";
import * as Schema from "effect/Schema";
import { openTerminalApplication } from "../src/terminal-application.js";
import { renderTuiConversation } from "../src/frame-renderer.js";
import { createTuiFixture } from "./fixture.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";

type Pending = typeof mcpFormApprovalContract.projection.schema.Type.pending;
const encodeProjection = Schema.encodeSync(
  mcpFormApprovalContract.projection.schema,
);
const decodeAnswer = Schema.decodeUnknownSync(
  mcpFormApprovalContract.commands.answer.input,
);
type Answer = typeof mcpFormApprovalContract.commands.answer.input.Type;
type Respond = (input: Answer) => Promise<McpFormAnswerResult>;

function form(
  id: string,
  title = "Allow computer.exec (external)?",
  revision = 7,
): Pending[number] {
  return {
    id,
    approval: {
      record: {
        recordId: `record-${id}`,
        revision,
        requester: {
          principalId: "principal-1",
          agentId: "agent-1",
          sessionId: "session-1",
          displayName: "Research Agent",
        },
        module: "computer",
        operation: title === "Allow computer.exec (external)?" ? "exec" : title,
        access: "external",
        description: {
          title,
          inputBytes: 4321,
          inputSha256: "0123456789abcdef".repeat(4),
        },
        authorityFence: "fixture-authority",
        reversibility: "irreversible-external",
        state: "pending",
        by: null,
        reason: null,
        requestedAt: 100,
        expiresAt: Date.now() + 3_600_000,
        updatedAt: 100,
      },
      canAnswer: true,
      fingerprint,
      inputJson: "{}",
      canSetAutoApprove: false,
    },
  };
}

const fingerprint = "f".repeat(64);
const heading = "Research Agent wants to use computer.exec";

/** Press the card's own button the way a person does, once it can be pressed. */
async function press(
  setup: Awaited<ReturnType<typeof testRender>>,
  ...keys: ("card" | "left" | "enter" | "escape" | "tab")[]
) {
  for (const key of keys)
    await pressDecodedKey(setup, () => {
      if (key === "card") setup.mockInput.pressTab({ shift: true });
      else if (key === "left") setup.mockInput.pressArrow("left");
      else if (key === "enter") setup.mockInput.pressEnter();
      else if (key === "escape") setup.mockInput.pressEscape();
      else setup.mockInput.pressTab();
    });
}
const settle = () => act(async () => delay(550));
async function approve(setup: Awaited<ReturnType<typeof testRender>>) {
  await settle();
  await press(setup, "card", "left", "enter");
}

/** Faithful Session projection/command seam, not an attachment-authority fake. */
async function formSession(respond?: Respond) {
  const fixture = createTuiFixture();
  const snapshot = await fixture.session.read();
  let pending: Pending = [];
  const calls: { extensionId: string; name: string; input: Json }[] = [];
  const extensions = (): SessionExtensionSlots => ({
    ...snapshot.extensions,
    [mcpFormApprovalContract.id]: {
      status: "running",
      revision: "sha256:form-fixture",
      value: encodeProjection({ pending }),
    },
  });
  const publish = (next: Pending) => {
    pending = next;
    fixture.pushFrame({
      kind: "update",
      delivery: "live",
      cursor: snapshot.cursor,
      messages: [],
      terminals: [],
      activity: snapshot.activity,
      attention: snapshot.attention,
      extensions: extensions(),
      pending: snapshot.pending,
    });
  };
  const session: ParakeetSession = {
    ...fixture.session,
    read: async () => ({
      ...(await fixture.session.read()),
      extensions: extensions(),
    }),
    watch: async () => {
      const watch = await fixture.session.watch();
      return {
        ...watch,
        snapshot: { ...watch.snapshot, extensions: extensions() },
      };
    },
    extension: (extensionId) =>
      extensionId !== mcpFormApprovalContract.id
        ? fixture.session.extension(extensionId)
        : {
            call: async (name, input) => {
              calls.push({ extensionId, name, input });
              if (name !== "answer") throw new Error("Unexpected form command");
              const answer = decodeAnswer(input);
              if (!pending.some((entry) => entry.id === answer.id))
                return { kind: "refused", reason: "not-pending" };
              const selected = pending.find((entry) => entry.id === answer.id);
              if (selected === undefined)
                throw new Error("Pending fixture disappeared");
              const result: McpFormAnswerResult =
                respond === undefined
                  ? { kind: "answered", view: selected.approval }
                  : await respond(answer);
              if (result.kind === "answered")
                publish(pending.filter((entry) => entry.id !== answer.id));
              return result;
            },
          },
  };
  return { session, publish, calls, fixture };
}

async function mount(respond?: Respond) {
  const producer = await formSession(respond);
  const setup = await testRender(<box />, { width: 80, height: 24 });
  const app = await openTerminalApplication({
    signals: { on: () => undefined, off: () => undefined },
    createQueryClient,
    createRenderer: () => Promise.resolve(setup.renderer),
    createRoot,
    createWhistle,
    enableKeymap: true,
  });
  if (app === undefined) throw new Error("Terminal did not open");
  app.inputHandoff?.pause();
  act(() => {
    renderTuiConversation(app.root, app.queryClient, {
      session: producer.session,
      commands: app.commands,
      commandHost: app.commandHost,
    });
  });
  await waitForFrame(setup, (frame) => frame.includes("Ask anything"));
  return {
    producer,
    setup,
    close: async () => {
      await act(async () => app.close());
    },
  };
}

test("a watched canonical approval displays ledger facts and answers with its revision", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("host-minted-1")]);
    });
    await waitForFrame(
      setup,
      (frame) =>
        frame.includes(heading) &&
        frame.includes("Approve") &&
        frame.includes("Deny"),
    );
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Research Agent");
    expect(frame).not.toContain("4321 bytes");
    expect(frame).not.toContain("SHA-256");
    await approve(setup);
    expect(producer.calls).toEqual([
      {
        extensionId: "botanical-local-mcp-form",
        name: "answer",
        input: {
          id: "host-minted-1",
          decision: "approve",
          expectedRevision: 7,
          fingerprint,
        },
      },
    ]);
    expect(producer.fixture.watchCalls()).toBe(1);
    expect(producer.fixture.abortCalls()).toBe(0);
    expect(producer.fixture.cancelCalls()).toEqual([]);
  } finally {
    await close();
  }
});

for (const action of ["deny", "escape"]) {
  test(`a watched approval ${action === "deny" ? "sends deny" : "dismisses without answering"} for human ${action}`, async () => {
    const { producer, setup, close } = await mount();
    try {
      act(() => {
        producer.publish([form("host-minted-2")]);
      });
      await waitForFrame(setup, (frame) => frame.includes(heading));
      await press(setup, "card");
      if (action === "deny") await press(setup, "enter", "enter");
      else await press(setup, "escape");
      expect(producer.calls).toEqual(
        action === "escape"
          ? []
          : [
              {
                extensionId: "botanical-local-mcp-form",
                name: "answer",
                input: {
                  id: "host-minted-2",
                  decision: "deny",
                  expectedRevision: 7,
                  fingerprint,
                },
              },
            ],
      );
      expect(producer.fixture.abortCalls()).toBe(0);
      expect(producer.fixture.cancelCalls()).toEqual([]);
    } finally {
      await close();
    }
  });
}

for (const [reason, words] of [
  ["not-attached", "This session isn't connected anymore."],
  ["not-pending", "This request changed."],
] as const) {
  test(`a ${reason} refusal is visible, not approval success`, async () => {
    const { producer, setup, close } = await mount(() =>
      Promise.resolve({ kind: "refused", reason }),
    );
    try {
      act(() => {
        producer.publish([form("refused-form")]);
      });
      await waitForFrame(setup, (frame) => frame.includes(heading));
      await approve(setup);
      const frame = await waitForFrame(setup, (frame) => frame.includes(words));
      expect(frame).not.toContain("approved successfully");
      expect(producer.calls).toHaveLength(1);
      expect(producer.calls[0]?.input).toEqual({
        id: "refused-form",
        decision: "approve",
        expectedRevision: 7,
        fingerprint,
      });
    } finally {
      await close();
    }
  });
}

test("Esc steps back once from the reason, then gives the keys to the message, through the terminal's own keymap", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("two-escapes")]);
    });
    await waitForFrame(setup, (frame) => frame.includes(heading));
    await press(setup, "card", "enter");
    await waitForFrame(setup, (frame) => frame.includes("Esc back"));
    await press(setup, "escape");
    // One Esc is one step: back to the buttons, still asking.
    const back = await waitForFrame(setup, (frame) =>
      frame.includes("Esc message"),
    );
    expect(back).toContain("Approve once");
    await press(setup, "escape");
    await waitForFrame(setup, (frame) => frame.includes("Shift+Tab answer"));
    expect(producer.calls).toEqual([]);
    expect(producer.fixture.cancelCalls()).toEqual([]);
  } finally {
    await close();
  }
});

test("a withdrawn form closes without a redundant or stale answer command", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("withdrawn")]);
    });
    await waitForFrame(setup, (frame) => frame.includes(heading));
    act(() => {
      producer.publish([]);
    });
    await waitForFrame(
      setup,
      (frame) => frame.includes("Ask anything") && !frame.includes(heading),
    );
    expect(producer.calls).toEqual([]);
  } finally {
    await close();
  }
});

test("a replaced pending id cannot answer its successor", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("old", "Earlier form")]);
    });
    await waitForFrame(setup, (frame) => frame.includes("Earlier form"));
    act(() => {
      producer.publish([form("new", "Replacement form")]);
    });
    await waitForFrame(
      setup,
      (frame) =>
        frame.includes("Replacement form") && !frame.includes("Earlier form"),
    );
    expect(producer.calls).toEqual([]);
    await approve(setup);
    expect(producer.calls[0]?.input).toEqual({
      id: "new",
      decision: "approve",
      expectedRevision: 7,
      fingerprint,
    });
    expect(producer.calls).toHaveLength(1);
  } finally {
    await close();
  }
});

test("a second form only changes the number, and gets its own half second", async () => {
  const { producer, setup, close } = await mount();
  const first = form("first", "First form");
  const second = form("second", "Second form");
  try {
    act(() => {
      producer.publish([first]);
    });
    await waitForFrame(setup, (frame) => frame.includes("First form"));
    await settle();
    await press(setup, "card", "left");
    act(() => {
      producer.publish([first, second]);
    });
    const both = await waitForFrame(setup, (frame) => frame.includes("1 of 2"));
    expect(both).toContain("First form");
    expect(both).not.toContain("Second form");
    // Two quick presses: the second must not reach the card that takes its place.
    await press(setup, "enter", "enter");
    await waitForFrame(setup, (frame) => frame.includes("Second form"));
    expect(producer.calls.map((call) => call.input)).toEqual([
      { id: "first", decision: "approve", expectedRevision: 7, fingerprint },
    ]);
  } finally {
    await close();
  }
});

test("typing while a card waits, and from the card itself, reaches the message whole", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("typing")]);
    });
    await waitForFrame(setup, (frame) => frame.includes(heading));
    await settle();
    await act(async () => setup.mockInput.typeText("1 file "));
    await press(setup, "card", "left");
    await act(async () => setup.mockInput.typeText("is wrong"));
    await waitForFrame(setup, (frame) => frame.includes("1 file is wrong"));
    expect(producer.calls).toEqual([]);
  } finally {
    await close();
  }
});

test("losing an answer response is an unconfirmed outcome, never success or automatic retry", async () => {
  const { producer, setup, close } = await mount(() =>
    Promise.reject(new Error("Response lost")),
  );
  try {
    act(() => {
      producer.publish([form("unconfirmed")]);
    });
    await waitForFrame(setup, (frame) => frame.includes(heading));
    await approve(setup);
    await waitForFrame(
      setup,
      (frame) =>
        frame.includes("Couldn't send your answer.") &&
        frame.includes("It may not have been"),
    );
    expect(producer.calls).toHaveLength(1);
  } finally {
    await close();
  }
});

test("closing the client releases its watch without answering through a dead attachment", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("closing")]);
    });
    await waitForFrame(setup, (frame) => frame.includes(heading));
    await close();
    expect(producer.calls).toEqual([]);
    expect(producer.fixture.closeCalls()).toBe(1);
  } finally {
    if (!setup.renderer.isDestroyed) await close();
  }
});

test("a read-only Session view never offers or sends an approval", async () => {
  const { producer, setup, close } = await mount();
  try {
    const pending = form("read-only");
    act(() => {
      producer.publish([
        { ...pending, approval: { ...pending.approval, canAnswer: false } },
      ]);
    });
    // Nothing to answer: the composer stays the composer.
    await act(async () => setup.renderOnce());
    const frame = await waitForFrame(setup, (frame) =>
      frame.includes("Ask anything"),
    );
    expect(frame).not.toContain("Approve");
    expect(frame).not.toContain("Deny");
    expect(frame).not.toContain(heading);
    expect(producer.calls).toEqual([]);
  } finally {
    await close();
  }
});

test("a card that was left stays pending, and a new revision is answered as itself", async () => {
  const { producer, setup, close } = await mount();
  try {
    act(() => {
      producer.publish([form("same", "Revision seven", 7)]);
    });
    await waitForFrame(setup, (frame) => frame.includes("Revision seven"));
    await press(setup, "card", "escape");
    expect(producer.calls).toEqual([]);
    act(() => {
      producer.publish([form("same", "Revision eight", 8)]);
    });
    await waitForFrame(setup, (frame) => frame.includes("Revision eight"));
    await approve(setup);
    expect(producer.calls[0]?.input).toEqual({
      id: "same",
      decision: "approve",
      expectedRevision: 8,
      fingerprint,
    });
    expect(producer.calls).toHaveLength(1);
  } finally {
    await close();
  }
});

test("a submitted-only result is unconfirmed, never a completed approval", async () => {
  const { producer, setup, close } = await mount(() =>
    Promise.resolve({ kind: "submitted" }),
  );
  try {
    act(() => {
      producer.publish([form("unconfirmed-submit")]);
    });
    await waitForFrame(setup, (frame) => frame.includes(heading));
    await approve(setup);
    await waitForFrame(setup, (frame) =>
      frame.includes("Couldn't send your answer."),
    );
    expect(producer.calls).toHaveLength(1);
  } finally {
    await close();
  }
});
