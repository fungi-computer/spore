import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import type { ApprovalView } from "@fungi.computer/approvals";
import type { McpApprovalSource } from "../src/button/mcp-approval-source.js";
import { ApprovalComposer as Composer } from "./approval-composer-harness.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";
import { localExecEscapeReview } from "../../../runtimes/local/src/private-local-exec-review.js";
import { localExecRules } from "../../../runtimes/local/src/private-local-exec-rules.js";
import { localProjectGrantsDirectory } from "../../../runtimes/local/src/private-local-project-grants.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function rulesFile(root: string): Promise<string> {
  try {
    return await readFile(
      join(localProjectGrantsDirectory(root, root), "exec-rules.json"),
      "utf8",
    );
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
      return "";
    throw cause;
  }
}

const fingerprint = "f".repeat(64);

function approval(recordId = "approval-1", revision = 7): ApprovalView {
  return {
    record: {
      recordId,
      revision,
      requester: {
        principalId: "principal-1",
        agentId: "agent-1",
        sessionId: "session-1",
        displayName: "Research Agent",
      },
      module: "computer",
      operation: "exec",
      access: "external",
      description: {
        title: "Allow computer.exec (external)?",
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
  };
}

function fakeApprovals(respond?: McpApprovalSource["answer"]) {
  let pending: ApprovalView | undefined;
  const listeners = new Set<() => void>();
  const answers: Parameters<McpApprovalSource["answer"]>[0][] = [];
  const source: McpApprovalSource = {
    snapshot: () => pending,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    answer: async (input) => {
      answers.push(input);
      if (respond !== undefined) return respond(input);
      const view = pending;
      if (view?.record.recordId === input.recordId) {
        pending = undefined;
        for (const listener of listeners) listener();
        return {
          kind: "answered",
          view: {
            ...view,
            canAnswer: false,
            record: {
              ...view.record,
              state: input.decision === "deny" ? "denied" : "approved",
              revision: view.record.revision + 1,
              by: { kind: "human", memberId: "fixture-member" },
            },
          },
        };
      }
      return { kind: "refused", reason: "not-found" };
    },
  };
  return {
    source,
    answers,
    publish: (next: ApprovalView | undefined) => {
      pending = next;
      for (const listener of listeners) listener();
    },
  };
}

test("a withdrawn approval card disappears without becoming a chat message", async () => {
  const producer = fakeApprovals();
  const setup = await testRender(
    <Composer source={producer.source} width={80} height={30} />,
    { width: 80, height: 30 },
  );
  try {
    act(() => {
      producer.publish(approval());
    });
    await waitForFrame(setup, (frame) => frame.includes("Approve once"));
    act(() => {
      producer.publish(undefined);
    });
    const frame = await waitForFrame(
      setup,
      (frame) => !frame.includes("Approve once"),
    );
    expect(frame).not.toContain("Approval computer.exec");
    expect(frame).not.toContain("approval-1");
  } finally {
    setup.renderer.destroy();
  }
});

async function card(
  review?: McpApprovalSource["review"],
  width = 80,
  view = approval(),
  respond?: McpApprovalSource["answer"],
  height = 30,
) {
  const producer = fakeApprovals(respond);
  const source: McpApprovalSource =
    review === undefined ? producer.source : { ...producer.source, review };
  const setup = await testRender(
    <Composer source={source} width={width} height={height} />,
    { width, height },
  );
  act(() => {
    producer.publish(view);
  });
  if (view.canAnswer)
    await waitForFrame(setup, (frame) => frame.includes("Deny"));
  else await act(async () => setup.renderOnce());
  const press = async (...keys: string[]) => {
    for (const key of keys)
      await pressDecodedKey(setup, () => {
        if (key === "Enter") setup.mockInput.pressEnter();
        else if (key === "Esc") setup.mockInput.pressEscape();
        else if (key === "Shift+Tab") setup.mockInput.pressTab({ shift: true });
        else if (key === "Tab") setup.mockInput.pressTab();
        else if (key === "Right" || key === "Left" || key === "Down")
          setup.mockInput.pressArrow(
            key === "Left" ? "left" : key === "Right" ? "right" : "down",
          );
        else setup.mockInput.pressKey(key);
      });
  };
  return {
    setup,
    producer,
    press,
    /** Wait out the half second in which nothing can be approved. */
    settle: () => act(async () => delay(550)),
    frame: () => setup.captureCharFrame(),
    close: () => {
      act(() => {
        setup.renderer.destroy();
      });
    },
  };
}

const exec = (args: string[] = ["add", "hello.js"]) =>
  localExecEscapeReview(
    {
      executable: "git",
      args,
      escape: { justification: "Git metadata is read-only" },
    },
    "/project/fungi",
    { configuredRemotes: new Set<string>() },
  );

const flat = (frame: string) =>
  frame
    .split("\n")
    .map((line) => line.trim())
    .join(" ")
    .replace(/\s+/gu, " ");

/** From the message to the "Always allow…" step. */
const toRule = ["Shift+Tab", "Right", "Enter", "Right", "Enter"] as const;

test("an arriving card leaves the keys in the message", async () => {
  const view = await card(exec());
  try {
    await view.settle();
    await view.press("1", "Enter", "y", "Enter", "a");
    expect(view.frame()).toContain("draft: 1ya");
    expect(view.producer.answers).toEqual([]);
  } finally {
    view.close();
  }
});

test("Approve needs its own focus, the half second and Enter, and says what was shown", async () => {
  const view = await card(exec());
  try {
    await view.press("Shift+Tab", "Left", "Enter");
    expect(view.producer.answers).toEqual([]);
    await view.settle();
    await view.press(" ", "Enter", "Enter");
    expect(view.producer.answers).toEqual([
      {
        recordId: "approval-1",
        decision: "approve",
        expectedRevision: 7,
        fingerprint,
      },
    ]);
  } finally {
    view.close();
  }
});

test("a click only points; the press is Enter's", async () => {
  const view = await card(exec());
  try {
    await view.settle();
    const lines = view.frame().split("\n");
    const y = lines.findIndex((line) => line.includes("Approve once"));
    const x = lines[y]?.indexOf("Approve once") ?? 0;
    for (let clicks = 0; clicks < 3; clicks++)
      await act(async () => {
        await view.setup.mockMouse.click(x + 2, y);
        await view.setup.renderOnce();
      });
    expect(view.producer.answers).toEqual([]);
    await view.press("Enter");
    expect(view.producer.answers.map(({ decision }) => decision)).toEqual([
      "approve",
    ]);
  } finally {
    view.close();
  }
});

test("Deny opens one reason line: Esc goes back, empty is a plain Deny, a note is sent", async () => {
  for (const input of ["escape", "empty", "note"] as const) {
    const view = await card();
    try {
      await view.settle();
      await view.press("Shift+Tab", "Enter");
      const asking = await waitForFrame(view.setup, (value) =>
        value.includes("Why not?"),
      );
      expect(asking).not.toContain("Approve once");
      expect(asking).toContain("Enter deny");
      if (input === "escape") {
        await view.press("Esc");
        expect(view.frame()).toContain("Approve once");
        expect(view.producer.answers).toEqual([]);
        // Back on Deny, never on Approve.
        await view.press("Enter");
        expect(view.frame()).toContain("Why not?");
        continue;
      }
      if (input === "note")
        await act(async () => {
          await view.setup.mockInput.typeText("1 use the sandbox instead");
        });
      await view.press("Enter");
      const expected = {
        recordId: "approval-1",
        decision: "deny",
        expectedRevision: 7,
        fingerprint,
      } satisfies Parameters<McpApprovalSource["answer"]>[0];
      expect(view.producer.answers).toEqual([
        input === "note"
          ? { ...expected, denialNote: "1 use the sandbox instead" }
          : expected,
      ]);
    } finally {
      view.close();
    }
  }
});

test("letters, Tab and Esc on the card go back to the message, nothing lost and nothing sent", async () => {
  const view = await card(exec());
  try {
    await view.settle();
    await view.press("Shift+Tab", "Left", "y");
    await view.press("x");
    expect(view.frame()).toContain("draft: yx");
    for (const leave of ["Tab", "Esc"]) {
      await view.press("Shift+Tab", "Left", leave, "Enter");
      expect(view.frame()).toContain("Shift+Tab answer");
    }
    expect(view.producer.answers).toEqual([]);
    expect(view.producer.source.snapshot()?.record.state).toBe("pending");
  } finally {
    view.close();
  }
});

test("hints name only keys that work now", async () => {
  const view = await card(exec());
  try {
    expect(view.frame()).toContain("Shift+Tab answer");
    expect(view.frame()).not.toContain("press");
    await view.press("Shift+Tab");
    expect(view.frame()).toContain("Enter or 1-3 press");
    expect(view.frame()).not.toContain("Shift+Tab");
  } finally {
    view.close();
  }
});

for (const whole of [false, true])
  test(`a long command is approved in one press ${whole ? "after Show all" : "from the closed card"}`, async () => {
    const command = Array.from({ length: 12 }, (_, at) => `echo ${String(at)}`);
    const view = await card(
      {
        form: "shell",
        kind: "exec",
        command: command.join("\n"),
        cwd: "/project",
        justification: "Read every line",
      },
      80,
      approval(),
      undefined,
      60,
    );
    try {
      await view.settle();
      expect(view.frame()).toContain("echo 4");
      expect(view.frame()).not.toContain("echo 5");
      expect(view.frame()).toContain("Show all");
      if (whole) {
        await view.press("Shift+Tab", "Right", "Enter");
        expect(view.frame()).toContain("echo 11");
        expect(view.producer.answers).toEqual([]);
        await view.press("Enter");
      } else await view.press("Shift+Tab", "Left", "Enter");
      expect(view.producer.answers.map(({ decision }) => decision)).toEqual([
        "approve",
      ]);
    } finally {
      view.close();
    }
  });

test("a request too long for the terminal says its size and is approved in one press", async () => {
  const text = "x".repeat(300_000);
  const base = approval();
  const view = await card(undefined, 100, {
    ...base,
    inputJson: JSON.stringify({ text }),
    record: {
      ...base.record,
      description: { ...base.record.description, inputBytes: 300_011 },
    },
  });
  try {
    await view.settle();
    expect(view.frame()).toContain("too long to show here in full (300 KB)");
    await view.press("Shift+Tab", "Left", "Enter");
    expect(view.producer.answers.map(({ decision }) => decision)).toEqual([
      "approve",
    ]);
  } finally {
    view.close();
  }
});

test("Always allow needs Details, its own step and its own button", async () => {
  for (const [keys, decisions] of [
    [[], []],
    [["Enter"], []],
    [["Esc", "Enter"], []],
    [["Right", "Enter"], ["always-allow"]],
  ] as const) {
    const root = await mkdtemp(join(tmpdir(), "approval-card-rule-"));
    const view = await card(exec(), 80, approval(), (input) => {
      if (input.decision === "always-allow")
        localExecRules(root, root).add(["git", "add"]);
      return Promise.resolve({ kind: "refused", reason: "not-found" });
    });
    try {
      expect(view.frame()).not.toContain("Always allow");
      await view.press(...toRule);
      const step = flat(
        await waitForFrame(view.setup, (frame) => frame.includes("Back")),
      );
      expect(step).toContain("Always allow this command in this project?");
      expect(step).toContain("Command prefix git add");
      expect(step).not.toContain("Approve once");
      await view.settle();
      await view.press(...keys);
      expect(view.producer.answers.map(({ decision }) => decision)).toEqual([
        ...decisions,
      ]);
      const stored = await rulesFile(root);
      if (decisions.length > 0) expect(stored).toContain("git");
      else expect(stored).toBe("");
    } finally {
      view.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("a command that cannot be a rule offers none and says why under Details", async () => {
  const review = localExecEscapeReview(
    {
      executable: "git",
      args: ["commit", "-m", "approved"],
      escape: { justification: "Git metadata is read-only" },
    },
    "/project/fungi",
  );
  expect(review.prefix).toBeUndefined();
  const view = await card(review, 100, approval(), undefined, 60);
  try {
    await view.press("Shift+Tab", "Right", "Enter");
    const details = flat(view.frame());
    expect(details).toContain(
      "protected project Git repository is unavailable",
    );
    expect(details).not.toContain("Always allow");
  } finally {
    view.close();
  }
});

test("a replacement or a newer revision is answered with its own fingerprint", async () => {
  for (const next of [approval("new", 8), approval("approval-1", 8)]) {
    const view = await card();
    try {
      await view.settle();
      await view.press("Shift+Tab", "Left");
      act(() => {
        view.producer.publish({ ...next, fingerprint: "0".repeat(64) });
      });
      // The request changed under the finger: this press approves nothing.
      await view.press("Enter");
      expect(view.producer.answers).toEqual([]);
      await view.settle();
      await view.press("Shift+Tab", "Left", "Enter");
      expect(view.producer.answers).toEqual([
        {
          recordId: next.record.recordId,
          decision: "approve",
          expectedRevision: 8,
          fingerprint: "0".repeat(64),
        },
      ]);
    } finally {
      view.close();
    }
  }
});

test("a Git escape presents command, folder and reason, and keeps identifiers under Details", async () => {
  const view = await card(exec(), 80, approval(), undefined, 60);
  try {
    const main = view.frame();
    expect(main).toContain("Research Agent wants to run a command");
    expect(main).toContain("git add hello.js");
    expect(main).toContain("Where");
    expect(main).toContain("Git metadata is read-only");
    const hidden = [
      "principal-1",
      "agent-1",
      "session-1",
      "SHA-256",
      "approval-1",
      "bytes",
    ];
    for (const word of hidden) expect(main).not.toContain(word);
    await view.press("Shift+Tab", "Right", "Enter");
    const seen = [view.frame()];
    for (let scrolls = 0; scrolls < 30; scrolls++) {
      await view.press("Down");
      seen.push(view.frame());
    }
    for (const word of hidden) expect(seen.join("\n")).toContain(word);
    expect(view.producer.answers).toEqual([]);
  } finally {
    view.close();
  }
});

for (const [width, height] of [
  [80, 22],
  [80, 24],
  [60, 24],
  [80, 30],
  [120, 30],
] as const)
  test(`${String(width)}x${String(height)} git push rule names hooks, push and remote risks once, before the grant`, async () => {
    const view = await card(
      exec(["push"]),
      width,
      approval(),
      undefined,
      height,
    );
    try {
      for (const line of view.frame().split("\n"))
        expect(line.length).toBeLessThanOrEqual(width);
      await view.press(...toRule);
      const step = flat(
        await waitForFrame(view.setup, (value) => value.includes("Back")),
      );
      expect(step).toContain("Always allow this command in this project?");
      expect(step).toContain("Command prefix git push");
      expect(step).toContain("It can push, force-push or delete any branch.");
      expect(step).toContain("Remotes can use your SSH keys.");
      expect(step).toContain("Agents in this project can run git push");
      expect(
        step.match(/Git hooks in this project can run code as you/gu),
      ).toHaveLength(1);
      expect(step).toContain("Always allow and run it now");
      expect(view.producer.answers).toEqual([]);
    } finally {
      view.close();
    }
  });

test("shell and extension install never offer Always allow; extension discloses its authority", async () => {
  for (const review of [
    localExecEscapeReview(
      { command: "echo hello", escape: { justification: "Needs access" } },
      "/project/fungi",
    ),
    localExecEscapeReview(
      {
        executable: "fungi",
        args: ["extension", "add", "./tools/linter"],
        escape: { justification: "Installing the project's linter extension." },
      },
      "/project/fungi",
    ),
  ]) {
    const view = await card(review, 80, approval(), undefined, 60);
    try {
      if (review.kind === "extension-install")
        expect(flat(view.frame())).toContain(
          "Extensions run inside Fungi with access to every Agent.",
        );
      await view.press("Shift+Tab", "Right", "Enter");
      expect(view.frame()).toContain("Hide details");
      expect(view.frame()).not.toContain("Always allow");
    } finally {
      view.close();
    }
  }
});

test("someone who may not answer sees no card", async () => {
  const record = approval();
  const view = await card(exec(), 80, {
    ...record,
    record: { ...record.record, state: "approved" },
    canAnswer: false,
  });
  try {
    expect(view.frame()).not.toContain("Approve once");
    expect(view.frame()).toContain("Ask anything");
  } finally {
    view.close();
  }
});

test("each refusal says what happened, and the request still waits", async () => {
  for (const [reason, always, expected] of [
    ["stale-revision", false, "This request changed"],
    ["not-eligible", false, "You can't answer this request. Nothing ran."],
    ["not-eligible", true, "Always allow isn't available for this command."],
  ] as const) {
    const view = await card(exec(), 80, approval(), () =>
      Promise.resolve({ kind: "refused", reason }),
    );
    try {
      await view.press(...(always ? toRule : ["Shift+Tab"]));
      await view.settle();
      await view.press(always ? "Right" : "Left", "Enter");
      await waitForFrame(view.setup, (frame) => flat(frame).includes(expected));
      expect(view.producer.source.snapshot()?.record.state).toBe("pending");
    } finally {
      view.close();
    }
  }
});
