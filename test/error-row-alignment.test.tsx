import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { idleActivity } from "@fungi.computer/parakeet-testing";
import { createWhistle } from "@fungi.computer/whistle";
import type { SessionSnapshot } from "@fungi.computer/session-wire";
import { TuiFrame } from "../src/frame.js";
import { createDesignTuiFixture } from "./design-fixture.js";
import { captureFrame } from "./frame-capture.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";

const zeroUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** One finished tool call, then a run that stopped with an error and no text. */
const failedRunSnapshot: SessionSnapshot = {
  pending: { total: 0, prompts: [], hasMore: false },
  sessionId: "tui-error-row",
  cursor: "error-row-cursor",
  hasMore: false,
  oldestCursor: null,
  messages: [
    {
      id: "question",
      commandId: "turn",
      sequence: 1,
      value: { role: "user", content: "Search the forage notes", timestamp: 1 },
    },
    {
      id: "call",
      commandId: null,
      sequence: 2,
      value: {
        role: "assistant",
        api: "pi",
        provider: "camel",
        model: "auto",
        content: [
          {
            type: "toolCall",
            id: "search-call",
            name: "execute",
            arguments: { code: 'return await forage.search("morels")' },
          },
        ],
        stopReason: "toolUse",
        timestamp: 2,
        usage: zeroUsage,
      },
    },
    {
      id: "result",
      commandId: null,
      sequence: 3,
      value: {
        role: "toolResult",
        toolCallId: "search-call",
        toolName: "execute",
        content: [{ type: "text", text: "3 notes" }],
        isError: false,
        timestamp: 3,
      },
    },
    {
      id: "failed",
      commandId: null,
      sequence: 4,
      value: {
        role: "assistant",
        api: "pi",
        provider: "camel",
        model: "auto",
        content: [],
        stopReason: "error",
        timestamp: 4,
        usage: zeroUsage,
      },
    },
  ],
  terminals: [],
  compactions: [],
  activity: idleActivity,
  toolOutput: [],
  progress: null,
  extensions: {},
  attention: [],
};

for (const width of [80, 160]) {
  test(`a model error without a reason keeps its reference in the thread after attention is dismissed (${String(width)})`, async () => {
    const fixture = createDesignTuiFixture({ snapshot: failedRunSnapshot });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const commands = createWhistle();
    const setup = await testRender(
      <QueryClientProvider client={client}>
        <TuiFrame
          session={fixture.session}
          commands={commands}
          initialTheme="mocha"
        />
      </QueryClientProvider>,
      { width, height: 30 },
    );
    try {
      const frame = await waitForFrame(setup, (value) =>
        value.includes("Internal model error, ref failed."),
      );
      expect(frame.split("Internal model error, ref failed.")).toHaveLength(2);
      expect(frame).not.toContain("This run couldn’t finish");
      expect(frame).toContain("forage.search");
      await captureFrame(
        setup,
        process.env.TUI_ERROR_ROW_CAPTURE_DIR,
        `error-row-${String(width)}`,
      );
      await pressDecodedKey(setup, () => {
        setup.mockInput.pressEscape();
      });
      const dismissed = await waitForFrame(
        setup,
        (value) => !value.includes("Reply failed"),
      );
      expect(dismissed).toContain("forage.search");
      expect(dismissed).toContain("Internal model error, ref failed.");
    } finally {
      await destroyTestRenderer(setup);
      client.clear();
      commands.close();
      await fixture.waitForClose();
    }
  });
}
