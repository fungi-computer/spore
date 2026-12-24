import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { createQueryClient } from "@fungi.computer/agar/query";
import {
  QueryClientProvider,
  defaultScheduler,
  notifyManager,
} from "@tanstack/react-query";
import { createWhistle } from "@fungi.computer/whistle";
import type { ParakeetSession } from "@fungi.computer/parakeet/headless";
import type { SessionExtensionSlots } from "@fungi.computer/session-wire";
import * as Schema from "effect/Schema";
import planClient from "@fungi.computer/shiitake-extensions/plan/client";
import {
  planContract,
  PlanProjection,
  type Plan,
} from "@fungi.computer/shiitake-extensions/plan";
import { setTimeout as delay } from "node:timers/promises";
import type { McpApprovalSource } from "../src/button/mcp-approval-source.js";
import { TuiFrame } from "../src/frame.js";
import { createTuiFixture } from "./fixture.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { waitForFrame } from "./native-readiness.js";

const plan: Plan = {
  steps: Array.from({ length: 30 }, (_, at) => ({
    step: `Step ${String(at)}`,
    status: at === 0 ? ("in_progress" as const) : ("pending" as const),
  })),
};
const slots: SessionExtensionSlots = {
  [planContract.id]: {
    status: "running",
    revision: "sha256:fixture",
    value: Schema.encodeSync(PlanProjection)({
      plan,
      history: {
        events: [{ id: "1", sequence: 1, at: 1, commandId: null, event: plan }],
        omitted: 0,
        nextSequence: 2,
      },
    }),
    catalog: {
      protocol: "whistle.catalog/v1",
      commands: [
        {
          id: "plan",
          title: "Plan",
          category: "Conversation",
          projections: { slash: { aliases: ["plan"] } },
        },
      ],
    },
  },
};
const view: NonNullable<ReturnType<McpApprovalSource["snapshot"]>> = {
  record: {
    recordId: "approval-1",
    revision: 1,
    requester: {
      principalId: "agent-1",
      agentId: "agent-1",
      sessionId: "session-1",
      displayName: "Gardener",
    },
    module: "computer",
    operation: "exec",
    access: "external",
    description: { title: "Run", inputBytes: 2, inputSha256: "0".repeat(64) },
    authorityFence: "fixture",
    reversibility: "reversible",
    state: "pending",
    by: null,
    reason: null,
    requestedAt: 1,
    expiresAt: Date.now() + 3_600_000,
    updatedAt: 1,
  },
  inputJson: "{}",
  fingerprint: "f".repeat(64),
  canAnswer: true,
  canSetAutoApprove: false,
};

/** The owner's own trouble: a Plan panel left open took the arrows and Esc. */
test("with the Plan panel open, the arrows and Esc reach the card once it has the keys", async () => {
  notifyManager.setScheduler(queueMicrotask);
  const fixture = createTuiFixture();
  const session: ParakeetSession = {
    ...fixture.session,
    read: async (input) => ({
      ...(await fixture.session.read(input)),
      extensions: slots,
    }),
    watch: async (input) => {
      const watch = await fixture.session.watch(input);
      return { ...watch, snapshot: { ...watch.snapshot, extensions: slots } };
    },
    extension: () => ({ call: () => Promise.resolve({ type: "done" }) }),
  };
  let pending: typeof view | undefined;
  const listeners = new Set<() => void>();
  const answers: string[] = [];
  const source: McpApprovalSource = {
    snapshot: () => pending,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    review: {
      form: "shell",
      kind: "exec",
      command: "pnpm test",
      cwd: "/home/you/garden",
      justification: "Check the garden",
    },
    answer: (input) => {
      answers.push(input.decision);
      return Promise.resolve({ kind: "refused", reason: "not-found" });
    },
  };
  const commands = createWhistle();
  const query = createQueryClient();
  const setup = await testRender(
    <QueryClientProvider client={query}>
      <TuiFrame
        initialTheme="mocha"
        session={session}
        clients={[planClient]}
        commands={commands}
        mcpApprovals={source}
      />
    </QueryClientProvider>,
    { width: 100, height: 48, kittyKeyboard: true },
  );
  const press = async (...keys: ("card" | "enter" | "escape" | "left")[]) => {
    for (const key of keys) {
      act(() => {
        if (key === "card") setup.mockInput.pressTab({ shift: true });
        else if (key === "enter") setup.mockInput.pressEnter();
        else if (key === "escape") setup.mockInput.pressEscape();
        else setup.mockInput.pressArrow("left");
      });
      await act(async () => setup.renderOnce());
    }
    return setup.captureCharFrame();
  };
  try {
    await waitForFrame(setup, (frame) => frame.includes("Step 0"));
    await act(async () => setup.mockInput.typeText("/plan"));
    await press("enter");
    await waitForFrame(setup, (frame) => frame.includes("↑/↓ scroll"));
    act(() => {
      pending = view;
      for (const listener of listeners) listener();
    });
    // The panel stays open and no longer says it has the keys.
    const arrived = await waitForFrame(setup, (frame) =>
      frame.includes("Approve once"),
    );
    expect(arrived).toContain("Step 1");
    expect(arrived).toContain("Shift+Tab answer");
    expect(arrived).not.toContain("↑/↓ scroll");
    await act(async () => delay(550));
    // Esc on the card is the card's: the panel stays open.
    await press("card", "enter");
    expect(setup.captureCharFrame()).toContain("Why not?");
    const back = await press("escape");
    expect(back).toContain("Approve once");
    expect(back).toContain("Step 1");
    await act(async () => delay(550));
    await press("left", "enter");
    expect(answers).toEqual(["approve"]);
    expect(fixture.cancelCalls()).toEqual([]);
  } finally {
    await destroyTestRenderer(setup);
    query.clear();
    commands.close();
    await fixture.waitForClose();
    notifyManager.setScheduler(defaultScheduler);
  }
});
