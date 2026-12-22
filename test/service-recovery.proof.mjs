import {
  boundedCompletion,
  pressDecodedKey,
  waitForFrame,
} from "./native-readiness.js";
import { executeAlias } from "./command-selection.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { noOpClientExtensions } from "./client-extension-fixture.mjs";
import { act } from "react";
import { CodeRenderable, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { notifyManager } from "@tanstack/query-core";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { runTuiCli } from "@fungi.computer/spore/cli-runtime";

function nodes(node) {
  return [node, ...node.getChildren().flatMap(nodes)];
}

/** Real service/read/watch; only observation failure and model completion are controlled. */
export async function proveServiceRecovery({
  manager,
  root,
  owner,
  started,
  release,
}) {
  const failedObservation = Promise.withResolvers();
  const secondFailure = Promise.withResolvers();
  // Recovery that heals within a second shows nothing, so each loss is held
  // open, by its replacement watch, until the footer has reported it.
  const replacementGates = new Map([
    [2, Promise.withResolvers()],
    [4, Promise.withResolvers()],
  ]);
  const commands = createWhistle();
  const mounted = Promise.withResolvers();
  const watchReady = Promise.withResolvers();
  const queryClient = createQueryClient();
  let setup;
  let watchCloses = 0;
  // Wait for automatic recovery to have reopened the observation `attempts`
  // times in all and for the footer to be live again.
  const recovered = async (attempts) => {
    for (
      let attempt = 0;
      attempt < 400 && watchAttempts < attempts;
      attempt += 1
    )
      await act(async () => {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
        await setup.renderOnce();
      });
    assert.ok(watchAttempts >= attempts, "recovery reopened the observation");
    // Live again: the shared Session query reports a live observation and the
    // footer has left "reconnecting". Recovery runs on the product's own clock,
    // so poll.
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const live = queryClient
        .getQueryCache()
        .getAll()
        .some(
          (query) =>
            query.state.status !== "error" &&
            query.state.data?.observation === "live",
        );
      if (live && !setup.captureCharFrame().includes("● reconnecting")) return;
      await act(async () => {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
        await setup.renderOnce();
      });
    }
    assert.fail("the recovered observation never went live");
  };
  let watchAttempts = 0;
  // The footer changes on the product's own clock, after a quiet delay in which
  // nothing schedules a render, so poll until it reads this.
  const footerReads = async (status) => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
        await setup.renderOnce();
      });
      if (setup.captureCharFrame().includes(status)) return;
    }
    assert.fail(`the footer never read ${status}`);
  };
  let running;
  let selected;
  // Native frame waits stop at renderer idle; first join the real stream-query error.
  async function failObservation(failure, cause) {
    const settled = Promise.withResolvers();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.query.state.status === "error" &&
        event.query.state.error === cause
      )
        settled.resolve();
    });
    try {
      await act(async () => {
        failure.reject(cause);
        await settled.promise;
        await new Promise((resolve) => notifyManager.schedule(resolve));
        await setup.renderOnce();
      });
    } finally {
      unsubscribe();
    }
  }
  async function capture(state) {
    const directory = process.env.TUI_PROOF_FRAME_DIR;
    if (directory === undefined) return;
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `service-${state}.txt`),
      setup.captureCharFrame(),
    );
  }
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await owner.session.command({
      type: "prompt",
      requestId: randomUUID(),
      text: "Hold recovery work",
      delivery: "steer",
    });
    await started;
    const concurrentQueueTexts = [
      "Concurrent queued work A",
      "Concurrent queued work B",
    ];
    await Promise.all(
      concurrentQueueTexts.map((text) =>
        owner.session.command({
          type: "prompt",
          requestId: randomUUID(),
          text,
          delivery: "followUp",
        }),
      ),
    );
    const queuedBeforeEdit = (await owner.session.read()).pending.prompts;
    assert.deepEqual(
      queuedBeforeEdit.map((prompt) => prompt.text).sort(),
      concurrentQueueTexts.sort(),
      "concurrent prompts are both accepted by the durable owner",
    );
    const queuedFirst = queuedBeforeEdit[0];
    const lastQueued = queuedBeforeEdit.at(-1);
    assert.ok(queuedFirst && lastQueued);
    selected = await manager.connect({
      invocationRoot: root,
      databasePath: owner.databasePath,
      sessionId: owner.sessionId,
    });
    const session = {
      ...selected.session,
      watch: async () => {
        const attempt = ++watchAttempts;
        if (attempt === 3) throw new Error("Controlled reconnect failure");
        await replacementGates.get(attempt)?.promise;
        const watch = await selected.session.watch();
        const iterator = watch.changes[Symbol.asyncIterator]();
        watchReady.resolve();
        return {
          ...watch,
          changes: {
            [Symbol.asyncIterator]: () => ({
              next: () =>
                attempt === 1
                  ? Promise.race([iterator.next(), failedObservation.promise])
                  : attempt === 2
                    ? Promise.race([iterator.next(), secondFailure.promise])
                    : iterator.next(),
              return: () =>
                iterator.return?.() ??
                Promise.resolve({ done: true, value: undefined }),
            }),
          },
          close: async () => {
            watchCloses += 1;
            await watch.close();
          },
        };
      },
    };
    await act(async () => {
      running = runTuiCli(
        {
          invocationRoot: root,
          databasePath: owner.databasePath,
          sessionId: owner.sessionId,
        },
        {
          prepareClientExtensions: noOpClientExtensions,
          createServiceManager: () => ({
            ...manager,
            connect: async () => ({ ...selected, session }),
          }),
          createWhistle: () => commands,
          createQueryClient: () => queryClient,
          loadThemePreference: async () => ({ theme: "mocha" }),
          enableKeymap: true,
          createRenderer: async (options) => {
            setup = await createTestRenderer({
              ...options,
              width: 90,
              height: 22,
              useKittyKeyboard: null,
            });
            mounted.resolve();
            return setup.renderer;
          },
        },
      );
      await mounted.promise;
    });
    await act(async () => {
      await setup.renderOnce();
    });
    await act(async () => {
      await Promise.race([
        watchReady.promise,
        running.then(() => {
          throw new Error("Client exited before observation opened");
        }),
      ]);
      await setup.renderOnce();
    });
    // The retained history arrives with the first live observation, however
    // long the owner takes to answer a loaded host; wait on that event.
    for (
      let attempt = 0;
      attempt < 400 &&
      !(
        setup.captureCharFrame().includes("Prove the installed client.") &&
        setup.captureCharFrame().includes("Hold recovery work")
      );
      attempt += 1
    )
      await act(async () => {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
        await setup.renderOnce();
      });
    await act(async () => {
      await setup.waitForFrame(
        (frame) =>
          frame.includes("Prove the installed client.") &&
          frame.includes("Hold recovery work"),
      );
    });
    const markdown = nodes(setup.renderer.root).filter(
      (node) => node instanceof TextRenderable,
    );
    assert.ok(
      markdown.some((node) => node.plainText.includes("INSTALLED_CLI_OK")),
      "retained assistant reaches native styled text",
    );
    await Promise.all(
      nodes(setup.renderer.root)
        .filter((node) => node instanceof CodeRenderable)
        .map((node) => node.highlightingDone),
    );
    await act(async () => {
      await setup.renderOnce();
    });
    assert.match(
      setup.captureCharFrame(),
      /INSTALLED_CLI_OK/,
      "assistant renders after native highlighting completes",
    );
    assert.notEqual(
      (await owner.session.read()).activity.queue.state,
      "idle",
      "real work remains held",
    );
    const queueNotices = [];
    const queueInteraction = {
      signal: new globalThis.AbortController().signal,
      prompt: () => Promise.reject(new Error("Queue commands do not prompt")),
      notify: (notice) => queueNotices.push(notice.message),
    };
    const runQueueCommand = async (action, origin = "programmatic") => {
      let outcome;
      await act(async () => {
        outcome = await executeAlias(commands, "queue", {
          origin,
          arguments: { action },
          interaction: queueInteraction,
        });
      });
      return outcome;
    };
    const refusal = await runQueueCommand("list", "agent");
    assert.equal(refusal.status, "failed");
    assert.equal(refusal.error.code, "human_confirmation_required");
    assert.deepEqual(queueNotices, []);
    assert.equal((await runQueueCommand("list")).status, "handled");
    assert.match(
      queueNotices[0],
      new RegExp(`queued · accepted: ${queuedFirst.text}`),
    );
    assert.match(
      queueNotices[0],
      new RegExp(`queued · accepted: ${lastQueued.text}`),
    );
    // Queue commands only list; recall belongs to the empty composer's Up gesture.
    await act(async () => {
      setup.mockInput.pressArrow("up");
      await setup.renderOnce();
    });
    // Frame passes do not wait for the real loopback cancellation request.
    let recalledSnapshot;
    await act(async () => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        recalledSnapshot = await owner.session.read();
        if (
          !recalledSnapshot.pending.prompts.some(
            (prompt) => prompt.commandId === lastQueued.commandId,
          )
        )
          break;
        await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
      }
    });
    await act(async () =>
      setup.waitForFrame((frame) => frame.includes(`› ${lastQueued.text}`)),
    );
    assert.deepEqual(
      recalledSnapshot.pending.prompts.map((prompt) => prompt.commandId),
      [queuedFirst.commandId],
      "Up returns the newest queued prompt to the composer without withdrawing its predecessor",
    );
    let settledSnapshot;
    await act(async () => {
      release();
      for (let attempt = 0; attempt < 100; attempt += 1) {
        settledSnapshot = await owner.session.read();
        if (
          settledSnapshot.terminals?.some(
            (terminal) =>
              terminal.commandId === lastQueued.commandId &&
              terminal.outcome === "cancelled",
          )
        )
          break;
        await new Promise((resolve) => globalThis.setTimeout(resolve, 25));
      }
    });
    assert.ok(
      settledSnapshot?.terminals?.some(
        (terminal) =>
          terminal.commandId === lastQueued.commandId &&
          terminal.outcome === "cancelled",
      ),
      "Watchdog settles the owner-accepted withdrawal after the active run",
    );
    assert.ok(
      settledSnapshot.terminals?.some(
        (terminal) =>
          terminal.commandId === queuedFirst.commandId &&
          terminal.outcome === "completed",
      ),
      "the earlier accepted prompt completes before the withdrawn last prompt",
    );
    assert.deepEqual(settledSnapshot.pending.prompts, []);
    await capture("live");
    const reconnectNotices = [];
    const reconnectInteraction = {
      signal: new globalThis.AbortController().signal,
      prompt: () => Promise.reject(new Error("Reconnect does not prompt")),
      notify: (notice) => reconnectNotices.push(notice.message),
    };
    await act(async () => {
      assert.deepEqual(
        (
          await executeAlias(commands, "reconnect", {
            origin: "slash",
            interaction: reconnectInteraction,
          })
        ).result,
        { kind: "nothing_to_reconnect", state: "connected" },
      );
    });
    assert.equal(watchAttempts, 1);
    await failObservation(
      failedObservation,
      new Error("Controlled observation failure"),
    );
    // A lost watch keeps its last label through a brief disconnect and then
    // reads "reconnecting"; its cause belongs to inspection, not the footer.
    await footerReads("● reconnecting");
    // A TUI route lives only as long as its watch, so recovery rebinds the
    // service and then reopens the observation by itself; wait for that.
    replacementGates.get(2).resolve();
    await recovered(2);
    await failObservation(
      secondFailure,
      new Error("Controlled second observation failure"),
    );
    await footerReads("● reconnecting");
    // The first recovery attempt's reopen is refused (the third watch); the
    // next one succeeds.
    replacementGates.get(4).resolve();
    await recovered(4);
    await setup.waitForFrame(
      (frame) =>
        frame.includes("Prove the installed client.") &&
        frame.includes("INSTALLED_CLI_OK"),
    );
    assert.match(
      setup.captureCharFrame(),
      /Prove the installed client\./,
      "history remains visible after observation fails",
    );
    assert.match(
      setup.captureCharFrame(),
      /INSTALLED_CLI_OK/,
      "assistant remains visible after observation fails",
    );
    await capture("unavailable");
    // Decoding and React's exit update must flush before joining the lifetime.
    // Awaiting running inside act can hold the very update that closes it.
    process.stderr.write("Installed CLI proof: decode Ctrl+C after recovery\n");
    // The withdrawn prompt is still in the composer after recovery. Once the
    // conversation is idle, the first Ctrl+C clears it and the next one exits.
    const draft = `› ${lastQueued.text}`;
    await waitForFrame(
      setup,
      (frame) => frame.includes(draft) && frame.includes("● idle"),
    );
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressKey("c", { ctrl: true });
    });
    await waitForFrame(setup, (frame) => !frame.includes(draft));
    assert.equal(setup.renderer.isDestroyed, false);
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressKey("c", { ctrl: true });
    });
    await boundedCompletion(running, "Ctrl+C service recovery exit");
    assert.equal(setup.renderer.isDestroyed, true);
    assert.equal(watchCloses, 3);
    assert.ok(await manager.status(), "client exit preserves the real service");
    assert.equal(
      (await owner.session.read()).activity.queue.state,
      "idle",
      "client exit preserves the settled durable Session",
    );
    const reopened = await manager.connect({
      invocationRoot: root,
      databasePath: owner.databasePath,
      sessionId: owner.sessionId,
    });
    try {
      assert.equal(reopened.sessionId, owner.sessionId);
      assert.deepEqual(
        (await reopened.session.read()).pending.prompts.map(
          (prompt) => prompt.text,
        ),
        [],
        "the owner queue remains settled after reopening the durable Session",
      );
      assert.ok(
        (await reopened.session.read()).terminals?.some(
          (terminal) =>
            terminal.commandId === lastQueued.commandId &&
            terminal.outcome === "cancelled",
        ),
        "the withdrawn prompt outcome survives reopening the durable Session",
      );
      assert.ok(
        (await reopened.session.read()).messages.some(
          ({ value }) => value.role === "assistant",
        ),
      );
    } finally {
      await reopened.close();
    }
  } finally {
    try {
      await act(async () => {
        release();
        if (running !== undefined) {
          if (!setup?.renderer.isDestroyed)
            await commands.execute(
              { namespace: "tui", id: "exit" },
              { origin: "slash" },
            );
        }
      });
      if (running !== undefined)
        await boundedCompletion(running, "service recovery cleanup");
      else await selected?.close();
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  }
}
