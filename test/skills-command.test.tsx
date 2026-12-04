import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { createQueryClient } from "@fungi.computer/agar/query";
import {
  QueryClientProvider,
  notifyManager,
  defaultScheduler,
} from "@tanstack/react-query";
import { createWhistle } from "@fungi.computer/whistle";
import type { WhistleCatalogStepV1 } from "@fungi.computer/whistle/catalog";
import { type Json } from "@fungi.computer/session-wire/extensions";
import type { ParakeetSession } from "@fungi.computer/parakeet/headless";
import type { SessionExtensionSlots } from "@fungi.computer/session-wire";
import { TuiFrame } from "../src/frame.js";
import { createTuiFixture } from "./fixture.js";

const personal = "/home/fixture/.agents/skills";

// The wire reply of the skills extension's `/skills` command.
const listing = {
  type: "prompt",
  prompt: {
    type: "choice",
    message: "Skills (2)",
    options: [
      {
        value: "botanical-retention",
        label: "botanical-retention",
        description: "Retain Botanical code",
      },
      {
        value: "herdr",
        label: "herdr",
        description: "Coordinate teams",
      },
    ],
  },
  next: { arguments: {}, answer: "name" },
} satisfies WhistleCatalogStepV1 & Json;
const details = {
  type: "done",
  notice: {
    type: "info",
    message: `herdr\nCoordinate teams\n${personal}/herdr/SKILL.md`,
  },
} satisfies WhistleCatalogStepV1 & Json;

test("/skills lists each discovered skill beside what it does", async () => {
  notifyManager.setScheduler(queueMicrotask);
  const fixture = createTuiFixture();
  const calls: [string, unknown][] = [];
  const slots = (): SessionExtensionSlots => ({
    "botanical-skills": {
      status: "running",
      revision: "sha256:fixture",
      value: null,
      catalog: {
        protocol: "whistle.catalog/v1",
        commands: [
          {
            id: "skills",
            title: "Skills",
            category: "Conversation",
            projections: { slash: { aliases: ["skills"] } },
          },
        ],
      },
    },
  });
  const session: ParakeetSession = {
    ...fixture.session,
    read: async (input) => ({
      ...(await fixture.session.read(input)),
      extensions: slots(),
    }),
    watch: async (input) => {
      const watch = await fixture.session.watch(input);
      return { ...watch, snapshot: { ...watch.snapshot, extensions: slots() } };
    },
    extension: () => ({
      call: (name, args) => {
        calls.push([name, args]);
        return Promise.resolve(calls.length === 1 ? listing : details);
      },
    }),
  };
  const commands = createWhistle();
  const query = createQueryClient();
  const setup = await testRender(
    <QueryClientProvider client={query}>
      <TuiFrame initialTheme="mocha" session={session} commands={commands} />
    </QueryClientProvider>,
    { width: 100, height: 30, kittyKeyboard: true },
  );
  const key = async (name: string) => {
    act(() => {
      setup.mockInput.pressKey(name);
    });
    await act(async () => setup.renderOnce());
  };
  const frame = async (text: string) =>
    act(async () => setup.waitForFrame((value) => value.includes(text)));
  try {
    await frame("Ask anything");
    await act(async () => setup.mockInput.typeText("/skills"));
    await key("RETURN");
    await frame("Skills (2)");
    const shown = setup.captureCharFrame();
    // Each skill's name is followed by its one-line description, never a path.
    const order = [
      "botanical-retention",
      "Retain Botanical code",
      "herdr",
      "Coordinate teams",
    ].map((text) => shown.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(shown).not.toContain("SKILL.md");
    await key("ARROW_DOWN");
    await key("RETURN");
    await frame("Coordinate teams");
    expect(calls).toEqual([
      ["skills", {}],
      ["skills", { name: "herdr" }],
    ]);
  } finally {
    await destroyTestRenderer(setup);
    query.clear();
    commands.close();
    await fixture.waitForClose();
    notifyManager.setScheduler(defaultScheduler);
  }
});
