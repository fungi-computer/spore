import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { Shiitake } from "@fungi.computer/shiitake";
import type { SessionAgent } from "@fungi.computer/session-wire";
import sharp from "sharp";
import {
  compatibilityRunDependencies,
  createCompatibilityRuntimeHost,
  createNativeSqliteOwnerFixture,
} from "../../../packages/shiitake/test/fixtures/native-sqlite-owner.fixture.js";
import { TuiFrame } from "../src/frame.js";
import { createTerminalInputHandoff } from "../src/button/terminal-input-handoff.js";
import { rendererInteraction } from "../src/renderer-interaction.js";
import { capturePicturePaste } from "../src/button/pasted-images.js";
import { terminalText } from "../src/button/terminal-text.js";
import { tuiDraftStorage } from "../src/button/draft-storage.js";
import { waitForFrame } from "./native-readiness.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import type { Setup } from "./frame-capture.js";

const root = mkdtempSync(join(tmpdir(), "fungi-pictures-native-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});
const name = "Screenshot 1.02\u202fPM.png";
const path = join(root, name);
writeFileSync(
  path,
  await sharp({
    create: { width: 64, height: 32, channels: 3, background: "#aa3366" },
  })
    .png()
    .toBuffer(),
);
const dropped = `${path.replace(/[ \u202f]/gu, (mark) => `\\${mark}`)} `;
// TuiFrame's default pane target uses the Session address for both identities.
const draftKey = (agent: SessionAgent, id: string) => {
  const address = agent.session(id).address;
  return `fungi.parakeet.drafts.v2:${JSON.stringify([address, address])}`;
};

async function conversation(
  sessionId: string,
  check: (setup: Setup, agent: SessionAgent) => Promise<void>,
  startScreenDrop?: string,
  afterCapture?: (setup: Setup) => void | Promise<void>,
) {
  const fixture = createNativeSqliteOwnerFixture();
  const runtime = createCompatibilityRuntimeHost();
  const agent = await Shiitake.make({
    ...compatibilityRunDependencies(),
    store: fixture.owner,
    runtime: runtime.runtime,
  });
  const client = createQueryClient();
  const commands = createWhistle();
  let handoff: ReturnType<typeof createTerminalInputHandoff> | undefined;
  const setup = await testRender(<box />, {
    width: 100,
    height: 30,
    ...rendererInteraction,
  });
  // A drop on the start screen becomes the new conversation's held paste.
  if (startScreenDrop !== undefined) {
    handoff = createTerminalInputHandoff(setup.renderer.keyInput);
    handoff.capture(
      startScreenDrop,
      capturePicturePaste(
        startScreenDrop,
        {},
        {
          home: root,
          temporary: tmpdir(),
        },
      ),
    );
    await afterCapture?.(setup);
  }
  await destroyTestRenderer(setup);
  const frame = await testRender(
    <QueryClientProvider client={client}>
      <TuiFrame
        session={agent.session(sessionId)}
        commands={commands}
        inputHandoff={handoff}
      />
    </QueryClientProvider>,
    { width: 100, height: 30, ...rendererInteraction },
  );
  try {
    await waitForFrame(frame, (text) => text.includes("›"));
    await check(frame, agent);
  } finally {
    handoff?.close();
    if (!frame.renderer.isDestroyed) await destroyTestRenderer(frame);
    commands.close();
    client.clear();
    await agent.close();
    fixture.close();
  }
}

/** A separate terminal root and query cache sharing only the real draft file. */
async function anotherTerminal(agent: SessionAgent, id: string) {
  const client = createQueryClient();
  const commands = createWhistle();
  const setup = await testRender(
    <QueryClientProvider client={client}>
      <TuiFrame session={agent.session(id)} commands={commands} />
    </QueryClientProvider>,
    { width: 100, height: 30, ...rendererInteraction },
  );
  await waitForFrame(setup, (text) => text.includes("›"));
  return {
    setup,
    async close() {
      await destroyTestRenderer(setup);
      commands.close();
      client.clear();
    },
  };
}

const drop = async (setup: Setup, text: string) => {
  await act(async () => {
    await setup.mockInput.pasteBracketedText(text);
  });
  if (text === dropped)
    await waitForFrame(setup, (frame) => frame.includes("PM.png ×"));
};
const enter = (setup: Setup) =>
  act(async () => {
    setup.mockInput.pressEnter();
    await setup.renderOnce();
  });

test("an unapproved picture is absent after reopening through the real draft file", async () => {
  await conversation("private-reopen", async (setup, agent) => {
    await drop(setup, dropped);
    await waitForFrame(setup, (text) => text.includes("PM.png ×"));
    await enter(setup);
    await waitForFrame(setup, (text) => text.includes("Send this picture?"));
    const saved = tuiDraftStorage.getItem(draftKey(agent, "private-reopen"));
    expect(saved).toContain('"omittedImages":1');
    expect(saved).not.toContain('"data":');
    expect(saved).not.toContain(path);
    // Return takes the existing default, Keep draft.
    await enter(setup);
    await waitForFrame(setup, (text) => !text.includes("Send this picture?"));
    await destroyTestRenderer(setup);
    const reopened = await anotherTerminal(agent, "private-reopen");
    try {
      // The whole notice sits on one line.
      const frame = await waitForFrame(reopened.setup, (text) =>
        text.includes("Unapproved picture left out. Attach it again."),
      );
      expect(frame).not.toContain("PM.png ×");
      await enter(reopened.setup);
      expect(
        (await agent.session("private-reopen").read()).pending.prompts,
      ).toHaveLength(0);
    } finally {
      await reopened.close();
    }
  });
});

test("a second terminal cannot silently send the first terminal's unapproved picture", async () => {
  await conversation("private-two-terminals", async (setup, agent) => {
    await drop(setup, dropped);
    await waitForFrame(setup, (text) => text.includes("PM.png ×"));
    await enter(setup);
    await waitForFrame(setup, (text) => text.includes("Send this picture?"));
    const second = await anotherTerminal(agent, "private-two-terminals");
    try {
      await waitForFrame(second.setup, (text) => text.includes("left out"));
      await enter(second.setup);
      expect(
        (await agent.session("private-two-terminals").read()).pending.prompts,
      ).toHaveLength(0);
      expect(setup.captureCharFrame()).toContain("Send this picture?");
    } finally {
      await second.close();
    }
  });
});

test("old saved pictures without a source require approval in both terminals", async () => {
  await conversation("old-saved-picture", async (setup, agent) => {
    await destroyTestRenderer(setup);
    const session = agent.session("old-saved-picture");
    // Exactly the pre-fix journal grammar, written through the real file adapter.
    tuiDraftStorage.setItem(
      draftKey(agent, "old-saved-picture"),
      JSON.stringify({
        draft: "",
        images: [
          {
            type: "image",
            mimeType: "image/png",
            data: readFileSync(path).toString("base64"),
          },
        ],
        pending: [],
      }),
    );
    const first = await anotherTerminal(agent, "old-saved-picture");
    const second = await anotherTerminal(agent, "old-saved-picture");
    try {
      for (const terminal of [first, second]) {
        await waitForFrame(terminal.setup, (text) =>
          text.includes("Image 1 ×"),
        );
        await enter(terminal.setup);
        const frame = await waitForFrame(terminal.setup, (text) =>
          text.includes("Send this picture?"),
        );
        expect(frame).toContain("source unknown");
        expect((await session.read()).pending.prompts).toHaveLength(0);
        await enter(terminal.setup);
        await waitForFrame(
          terminal.setup,
          (text) => !text.includes("Send this picture?"),
        );
      }
      expect((await session.read()).pending.prompts).toHaveLength(0);
      // Typing saves the draft again. The old picture stays in it, unasked
      // for still, until the person answers or removes it.
      await act(async () => {
        await first.setup.mockInput.typeText("later words");
      });
      await waitForFrame(first.setup, (text) => text.includes("later words"));
      const third = await anotherTerminal(agent, "old-saved-picture");
      try {
        await waitForFrame(
          third.setup,
          (text) => text.includes("later words") && text.includes("Image 1 ×"),
        );
        await enter(third.setup);
        await waitForFrame(third.setup, (text) =>
          text.includes("source unknown"),
        );
        expect((await session.read()).pending.prompts).toHaveLength(0);
      } finally {
        await third.close();
      }
    } finally {
      await second.close();
      await first.close();
    }
  });
});

test("the approval shows the filename on its own line even when its folder is cut", async () => {
  const folder = join(
    root,
    ...Array.from(
      { length: 5 },
      (_, i) => `long-folder-${String(i)}-${"a".repeat(35)}`,
    ),
  );
  mkdirSync(folder, { recursive: true });
  const deep = join(folder, "visible-name.png");
  writeFileSync(deep, readFileSync(path));
  await conversation("deep-source-name", async (setup, agent) => {
    await drop(setup, deep);
    await waitForFrame(setup, (frame) => frame.includes("visible-name.png ×"));
    await enter(setup);
    const frame = await waitForFrame(setup, (text) =>
      text.includes("Send this picture?"),
    );
    expect(
      frame.split("\n").some((line) => line.trim() === "visible-name.png"),
    ).toBe(true);
    expect(frame).toContain("d shows all");
    expect(
      (await agent.session("deep-source-name").read()).pending.prompts,
    ).toHaveLength(0);
  });
});

/**
 * Wait until the Session holds a sent prompt. The screen clears the draft and
 * lists the message before that save returns, so it cannot say when to read.
 */
const promptSaved = (setup: Setup, agent: SessionAgent, id: string) =>
  waitForFrame(
    setup,
    async () => (await agent.session(id).read()).pending.prompts.length > 0,
  );

async function sentPrompts(setup: Setup, agent: SessionAgent, id: string) {
  const review = await waitForFrame(setup, (frame) =>
    frame.includes("Send this picture?"),
  );
  expect(review).toContain(root);
  expect(review.replace(/\s+/gu, " ")).toContain(
    terminalText(name).replace(/\s+/gu, " "),
  );
  expect(review).toContain("Keep draft");
  expect((await agent.session(id).read()).pending.prompts).toHaveLength(0);
  await act(async () => {
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await setup.renderOnce();
  });
  await waitForFrame(setup, (frame) => frame.includes("1 image"));
  await promptSaved(setup, agent, id);
  return (await agent.session(id).read()).pending.prompts;
}

test("a dropped picture, reviewed before sending, reaches the Agent as an image and not a path", async () => {
  await conversation("dropped", async (setup, agent) => {
    await drop(setup, dropped);
    await enter(setup);
    const prompts = await sentPrompts(setup, agent, "dropped");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.text).toBe("");
    expect(prompts[0]?.images).toHaveLength(1);
    expect(prompts[0]?.images?.[0]?.mimeType).toBe("image/jpeg");
  });
});

test("an attached picture shows its name, and Backspace or its × removes it", async () => {
  await conversation("removed", async (setup) => {
    await drop(setup, dropped);
    let frame = await waitForFrame(setup, (text) => text.includes("PM.png ×"));
    expect(frame).not.toContain(root);
    await act(async () => {
      setup.mockInput.pressBackspace();
      await setup.renderOnce();
    });
    await waitForFrame(setup, (text) => !text.includes("PM.png ×"));
    await drop(setup, dropped);
    frame = await waitForFrame(setup, (text) => text.includes("PM.png ×"));
    const rows = frame.split("\n");
    const row = rows.findIndex((line) => line.includes("PM.png ×"));
    await act(async () => {
      await setup.mockMouse.click(rows[row]?.indexOf("×") ?? 0, row);
      await setup.renderOnce();
    });
    await waitForFrame(setup, (text) => !text.includes("PM.png ×"));
  });
});

test("a picture dropped on the start screen is attached to the new conversation", async () => {
  await conversation(
    "start-screen",
    async (setup, agent) => {
      await waitForFrame(setup, (text) => text.includes("PM.png ×"));
      await enter(setup);
      const prompts = await sentPrompts(setup, agent, "start-screen");
      expect(prompts[0]?.images).toHaveLength(1);
    },
    dropped,
  );
});

test("a floating temporary screenshot survives startup and sends with only its attachment row", async () => {
  const folder = join(root, "TemporaryItems", "NSIRD_screencaptureui_native");
  mkdirSync(folder, { recursive: true });
  const temporary = join(folder, name);
  writeFileSync(temporary, readFileSync(path));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = root;
  try {
    await conversation(
      "floating-no-question",
      async (setup, agent) => {
        const row = await waitForFrame(setup, (text) =>
          text.includes("PM.png ×"),
        );
        expect(row).not.toContain("Send this picture?");
        expect(
          (await agent.session("floating-no-question").read()).pending.prompts,
        ).toHaveLength(0);
        await enter(setup);
        const sent = await waitForFrame(setup, (text) =>
          text.includes("1 image"),
        );
        expect(sent).not.toContain("Send this picture?");
        await promptSaved(setup, agent, "floating-no-question");
        const { prompts } = (await agent.session("floating-no-question").read())
          .pending;
        expect(prompts[0]?.images).toHaveLength(1);
        expect(prompts[0]?.text).toBe("");
      },
      temporary,
      async (beforeMount) => {
        rmSync(temporary);
        await enter(beforeMount);
      },
    );
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});

test("a dropped path that is no picture is sent as text, not run as a command", async () => {
  await conversation("folder", async (setup, agent) => {
    await drop(setup, "/var/log/system.log");
    await enter(setup);
    await promptSaved(setup, agent, "folder");
    const { prompts } = (await agent.session("folder").read()).pending;
    expect(prompts.map((prompt) => prompt.text)).toEqual([
      "/var/log/system.log",
    ]);
  });
});

test("a typed picture path reads nothing and is sent as the words typed", async () => {
  await conversation("typed", async (setup, agent) => {
    await act(async () => setup.mockInput.typeText(path));
    await act(async () => setup.renderOnce());
    await enter(setup);
    await promptSaved(setup, agent, "typed");
    const { prompts } = (await agent.session("typed").read()).pending;
    expect(prompts.map((prompt) => prompt.text)).toEqual([path]);
    expect(prompts[0]?.images).toBeUndefined();
  });
});

const code = 'const a = `${ok ? "yes" : "no"}`;';

test("pasted code stays text in the chat", async () => {
  await conversation("code", async (setup) => {
    await drop(setup, code);
    await waitForFrame(setup, (text) => text.includes("const a ="));
  });
});

test("code pasted on the start screen reaches the new conversation", async () => {
  await conversation(
    "start-code",
    async (setup) => {
      await waitForFrame(setup, (text) => text.includes("const a ="));
    },
    code,
  );
});

test("Enter alone keeps a hostile path paste's picture private", async () => {
  await conversation("twice", async (setup, agent) => {
    await drop(setup, dropped);
    await enter(setup);
    await waitForFrame(setup, (frame) => frame.includes("Send this picture?"));
    await enter(setup);
    await waitForFrame(setup, (frame) => !frame.includes("Send this picture?"));
    expect((await agent.session("twice").read()).pending.prompts).toHaveLength(
      0,
    );
    await enter(setup);
    expect(await sentPrompts(setup, agent, "twice")).toHaveLength(1);
  });
});

test("a floating screenshot that vanishes during startup is not reopened by path", async () => {
  const temporary = join(root, `temporary ${name}`);
  const original = await sharp({
    create: { width: 64, height: 32, channels: 3, background: "#aa3366" },
  })
    .png()
    .toBuffer();
  writeFileSync(temporary, original);
  await conversation(
    "vanished",
    async (setup, agent) => {
      await waitForFrame(setup, (frame) => frame.includes("PM.png ×"));
      await enter(setup);
      expect(await sentPrompts(setup, agent, "vanished")).toHaveLength(1);
    },
    temporary,
    () => {
      rmSync(temporary);
    },
  );
});

test("words typed after a drop go with its picture", async () => {
  await conversation("words", async (setup, agent) => {
    await drop(setup, dropped);
    await act(async () => setup.mockInput.typeText("what is this"));
    await enter(setup);
    const prompts = await sentPrompts(setup, agent, "words");
    expect(prompts[0]?.text).toBe("what is this");
    expect(prompts[0]?.images).toHaveLength(1);
  });
});

test("a picture removed while another is shrunk does not come back", async () => {
  // Every attached picture is shrunk in a worker thread, so a small one is
  // still being shrunk when a key sent in the same turn as its paste lands.
  const second = join(root, "second-picture.png");
  writeFileSync(second, readFileSync(path));
  await conversation("removed-while-shrinking", async (setup, agent) => {
    await drop(setup, dropped);
    await act(async () => {
      await setup.mockInput.pasteBracketedText(second);
      setup.mockInput.pressBackspace();
      await setup.renderOnce();
    });
    const frame = await waitForFrame(setup, (text) =>
      text.includes("second-picture.png \u00d7"),
    );
    expect(frame).not.toContain("PM.png \u00d7");
    await enter(setup);
    await waitForFrame(setup, (text) => text.includes("Send this picture?"));
    expect(setup.captureCharFrame()).not.toContain("PM.png");
    expect(
      (await agent.session("removed-while-shrinking").read()).pending.prompts,
    ).toHaveLength(0);
  });
});

test("a recalled picture is not asked about here, and is kept and asked about after reopening", async () => {
  await conversation("recalled", async (setup, agent) => {
    const session = agent.session("recalled");
    await drop(setup, dropped);
    await enter(setup);
    await sentPrompts(setup, agent, "recalled");
    await act(async () => {
      setup.mockInput.pressArrow("up");
      await setup.renderOnce();
    });
    await waitForFrame(setup, (text) => text.includes("Image 1 \u00d7"));
    expect((await session.read()).pending.prompts).toHaveLength(0);
    const reopened = await anotherTerminal(agent, "recalled");
    try {
      await waitForFrame(reopened.setup, (text) =>
        text.includes("Image 1 \u00d7"),
      );
      await enter(reopened.setup);
      await waitForFrame(reopened.setup, (text) =>
        text.includes("source unknown"),
      );
    } finally {
      await reopened.close();
    }
    expect((await session.read()).pending.prompts).toHaveLength(0);
    await enter(setup);
    await waitForFrame(setup, (text) => text.includes("1 image"));
    expect(setup.captureCharFrame()).not.toContain("Send this picture?");
    await promptSaved(setup, agent, "recalled");
    expect((await session.read()).pending.prompts).toHaveLength(1);
  });
});
