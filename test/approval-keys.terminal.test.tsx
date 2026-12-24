import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import type { McpApprovalSource } from "../src/button/mcp-approval-source.js";
import { ApprovalComposer } from "./approval-composer-harness.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";
import { setTimeout as delay } from "node:timers/promises";

const command = 'rm -rf "My  Files"';
async function card() {
  const answers: string[] = [];
  const view: NonNullable<ReturnType<McpApprovalSource["snapshot"]>> = {
    record: {
      recordId: "approval-1",
      revision: 1,
      requester: {
        principalId: "agent-1",
        agentId: "agent-1",
        sessionId: "session-1",
        displayName: "Research Agent",
      },
      module: "computer",
      operation: "exec",
      access: "external",
      description: {
        title: "Allow computer.exec (external)?",
        inputBytes: 2,
        inputSha256: "0".repeat(64),
      },
      authorityFence: "fixture",
      reversibility: "irreversible-external",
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
  const source: McpApprovalSource = {
    snapshot: () => view,
    subscribe: () => () => undefined,
    review: {
      form: "shell",
      kind: "exec",
      command,
      cwd: "/home/fixture/garden",
      justification: "Tidy up",
    },
    answer: (input) => {
      answers.push(input.decision);
      return Promise.resolve({ kind: "refused", reason: "not-found" });
    },
  };
  const setup = await testRender(
    <ApprovalComposer source={source} width={100} height={36} />,
    { width: 100, height: 36 },
  );
  await waitForFrame(setup, (frame) => frame.includes("Approve once"));
  await act(async () => delay(550));
  return { answers, setup };
}

for (const [from, texts] of [
  ["the message", ["1 file is wrong", "j wrong", "1 "]],
  // A letter that is not one of the card's keys goes to the message.
  ["Approve once", ["wrong 1 file"]],
] as const)
  for (const typed of texts)
    test(`typing "${typed}" from ${from} never approves`, async () => {
      const { answers, setup } = await card();
      try {
        if (from === "Approve once") {
          await pressDecodedKey(setup, () => {
            setup.mockInput.pressTab({ shift: true });
          });
          await pressDecodedKey(setup, () => {
            setup.mockInput.pressArrow("left");
          });
        }
        await act(async () => {
          await setup.mockInput.typeText(typed);
        });
        await act(async () => setup.renderOnce());
        expect(answers).toEqual([]);
        expect(setup.captureCharFrame()).toContain(typed.trim());
      } finally {
        act(() => {
          setup.renderer.destroy();
        });
      }
    });

test("on the card, j and k move, 2 asks why not, where 1 is a letter, and 1 approves", async () => {
  const { answers, setup } = await card();
  const type = async (text: string) => {
    await act(async () => {
      await setup.mockInput.typeText(text);
    });
    await act(async () => setup.renderOnce());
    return setup.captureCharFrame();
  };
  try {
    expect(setup.captureCharFrame()).toMatch(
      /1 Approve once.*2 Deny.*3 Details/u,
    );
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressTab({ shift: true });
    });
    expect(await type("jk3")).toContain("Hide details");
    expect(await type("2")).toContain("Why not?");
    expect(await type("1 j")).toContain("1 j");
    expect(answers).toEqual([]);
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEscape();
    });
    await waitForFrame(setup, (frame) => frame.includes("Approve once"));
    await act(async () => delay(550));
    await type("1");
    expect(answers).toEqual(["approve"]);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("a command keeps every space it has", async () => {
  const { setup } = await card();
  try {
    expect(setup.captureCharFrame()).toContain(command);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});
