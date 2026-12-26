import { executeAlias } from "./command-selection.js";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { act } from "react";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { createWhistle } from "@fungi.computer/whistle";
import { runTuiCli } from "@fungi.computer/spore/cli-runtime";
import { createTuiFixture } from "./fixture.js";
import { noOpClientExtensions } from "./client-extension-fixture.mjs";
import { configuredModelAccess, modelHistory } from "./model-access-fixture.js";
import { waitForFrame } from "./native-readiness.js";

test("slash model saves update one mounted frame without duplicate commands", async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const fixture = createTuiFixture({
    messages: modelHistory("fixture", "model"),
  });
  const commands = createWhistle();
  const executions = [];
  const execute = commands.execute;
  const observedCommands = {
    ...commands,
    execute: async (command, options) => {
      const outcome = await execute(command, options);
      executions.push({ command, outcome });
      return outcome;
    },
  };
  const setup = await createTestRenderer({
    width: 72,
    height: 25,
    useKittyKeyboard: null,
  });
  const ready = Promise.withResolvers();
  // The CLI stops on this source, not on the process's own signals.
  const signals = new EventEmitter();
  let running;
  let preference = null;
  let renders = 0;
  let closes = 0;
  const models = [
    {
      id: "model",
      providerId: "fixture",
      name: "Fixture model",
      providerName: "Fixture",
      reasoning: ["low"],
    },
  ];
  try {
    await act(async () => {
      running = runTuiCli(
        { invocationRoot: "/tmp", databasePath: "/tmp/fixture.sqlite" },
        {
          signals,
          loadThemePreference: async () => ({ theme: "terminal" }),
          createWhistle: () => observedCommands,
          enableKeymap: true,
          createRoot: (renderer) => {
            const root = createRoot(renderer);
            return {
              unmount: root.unmount,
              render: (node) => {
                renders++;
                root.render(node);
              },
            };
          },
          createRenderer: async () => {
            ready.resolve();
            return setup.renderer;
          },
          prepareClientExtensions: noOpClientExtensions,
          createServiceManager: () => ({
            models: async () => ({ models, failures: [] }),
            auth: async () => configuredModelAccess(models),
            connect: async () => ({
              agentId: "agent-fixture",
              sessionId: "session-fixture",
              sandboxStatus: async () => ({
                mode: "full-access",
                available: true,
              }),
              databasePath: "/tmp/fixture.sqlite",
              effectiveModel: async () => ({
                agentName: "Shiitake",
                providerId: "fixture",
                providerName: "Fixture",
                modelId: "model",
                modelName: "Fixture model",
                credential: { kind: "api_key", source: "Fixture key" },
                label: `Shiitake · Fixture model${preference?.reasoning === undefined ? "" : ` · ${preference.reasoning}`} · Fixture key`,
              }),
              session: {
                ...fixture.session,
                modelPreference: {
                  read: async () => preference,
                  set: async (value) => {
                    preference = value;
                  },
                },
              },
              close: async () => {
                closes++;
              },
            }),
          }),
        },
      );
      await Promise.race([ready.promise, running]);
    });
    await act(async () => setup.renderOnce());
    // The footer already has a model even when the Session inherits its default.
    const { thinking } = await act(async () => ({
      thinking: executeAlias(observedCommands, "thinking", { origin: "slash" }),
    }));
    await waitForFrame(setup, (frame) =>
      frame.includes("Thinking level for Fixture model"),
    );
    await act(async () => setup.mockInput.pressEscape());
    await act(async () => thinking);
    assert.equal(preference, null);
    for (let attempt = 0; attempt < 2; attempt++) {
      await act(async () => setup.mockInput.pressKey("u", { ctrl: true }));
      await act(async () => setup.mockInput.typeText("/model"));
      await act(async () => setup.mockInput.pressEnter());
      // Each prompt opens after asynchronous provider and model reads, which
      // schedule no render; wait for its frame rather than one render pass.
      assert.match(
        await waitForFrame(setup, (frame) => frame.includes("SIGNED IN")),
        /POPULAR/u,
      );
      if (attempt === 0)
        await act(async () => setup.mockInput.pressArrow("down"));
      await act(async () => setup.mockInput.pressEnter());
      await waitForFrame(setup, (frame) =>
        /Choose a model[\s\S]*Fixture model/u.test(frame),
      );
      // Provider, model and thinking level all use Parakeet prompts.
      await act(async () => setup.mockInput.pressEnter());
      await waitForFrame(setup, (frame) =>
        frame.includes("Thinking level for Fixture model"),
      );
      await act(async () => setup.mockInput.pressArrow("down"));
      await act(async () => setup.mockInput.pressEnter());
      await act(async () => setup.renderOnce());
      await act(async () => setup.mockInput.pressEnter());
      // The command ends after its save and re-reads; the next one must not
      // be typed while this dialog is still open.
      const frame = await waitForFrame(
        setup,
        () =>
          executions.filter(({ command }) => command.id === "model").length ===
          attempt + 1,
      );
      assert.doesNotMatch(frame, /Canonical command ID|Error:/u);
      assert.match(frame, /fixture\/model/u);
      assert.doesNotMatch(
        frame,
        /Shiitake · Fixture model|Fixture model · low/u,
      );
      assert.deepEqual(preference, {
        providerId: "fixture",
        modelId: "model",
        reasoning: "low",
      });
      assert.equal(renders, 1);
      assert.equal(fixture.watchCalls(), 1);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const { help } = await act(async () => ({
        help: executeAlias(observedCommands, "help", {
          origin: "slash",
        }),
      }));
      await waitForFrame(setup, (frame) =>
        frame.includes("Type a message to start."),
      );
      await act(async () => setup.mockInput.pressKey("c", { ctrl: true }));
      await act(async () => help);
      await act(async () => setup.renderOnce());
      assert.doesNotMatch(
        setup.captureCharFrame(),
        /Type a message to start\./u,
      );
      assert.equal(setup.renderer.isDestroyed, false);
      assert.equal(renders, 1);
    }
    for (const alias of ["keys", "thinking"])
      assert.equal(
        observedCommands.snapshot().slash.find((row) => row.alias === alias)
          ?.consumesDraft,
        true,
      );
    const ctrlC = observedCommands
      .snapshot()
      .bindings.find(
        (row) => row.binding === "ctrl+c" && row.scope !== undefined,
      );
    assert.ok(ctrlC, "focused pane has an admitted Ctrl+C action");
    executions.length = 0;
    await act(async () => setup.mockInput.pressKey("c", { ctrl: true }));
    await act(async () => setup.renderOnce());
    assert.deepEqual(executions, [
      { command: ctrlC.command, outcome: { status: "handled" } },
    ]);
    assert.equal(setup.renderer.isDestroyed, true);
  } finally {
    await act(async () => {
      if (!setup.renderer.isDestroyed) signals.emit("SIGTERM");
    });
    await running;
    if (!setup.renderer.isDestroyed) setup.renderer.destroy();
  }
  assert.equal(closes, 1);
  assert.equal(setup.renderer.isDestroyed, true);
});
