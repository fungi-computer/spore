import {
  createUpdateLifecycle,
  updatePresentation,
} from "../src/update-lifecycle.js";
import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { act, useCallback, useState } from "react";
import { testRender } from "@opentui/react/test-utils";
import {
  ParakeetProvider,
  useStatus,
  type ParakeetReconnectOutcome,
  type ParakeetSession,
} from "@fungi.computer/parakeet/headless";
import type {
  SessionFrame,
  SessionSnapshot,
} from "@fungi.computer/session-wire";
import { idleActivity } from "@fungi.computer/parakeet-testing";
import { createQueryClient } from "@fungi.computer/agar/query";
import { QueryClientProvider } from "@tanstack/react-query";
import { DialogSurface } from "../src/button/dialog-surface.js";
import {
  TerminalUpdateContext,
  type ServiceRebind,
} from "../src/button/index.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";
import { waitForFrame } from "./native-readiness.js";
import {
  ServiceRecoveryContent,
  useServiceRecovery,
  type RecoveryClock,
  type ServiceRecoveryView,
} from "../src/panes/conversation/service-recovery.js";

async function record(name: string, frame: string) {
  const directory = process.env.TUI_RECONNECT_FRAMES;
  if (directory === undefined) return;
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, name), frame);
}

function testClock() {
  let now = 0;
  const pending = new Map<() => void, number>();
  const clock: RecoveryClock = {
    now: () => now,
    random: () => 0.5,
    schedule(callback, milliseconds) {
      pending.set(callback, now + milliseconds);
      return () => {
        pending.delete(callback);
      };
    },
  };
  return {
    clock,
    now: () => now,
    async advance(milliseconds: number) {
      const end = now + milliseconds;
      for (;;) {
        const next = [...pending].sort((a, b) => a[1] - b[1])[0];
        if (next === undefined || next[1] > end) break;
        now = next[1];
        pending.delete(next[0]);
        await act(() => {
          next[0]();
          return Promise.resolve();
        });
      }
      now = end;
    },
  };
}

test("reconnect delay jitters and reaches a 30-second ceiling without overlapping attempts", async () => {
  const timer = testClock();
  const attempts: number[] = [];
  const controls: ControlsRef = { current: undefined };
  const setup = await testRender(
    <Harness
      rebind={() => {
        attempts.push(timer.now());
        return Promise.resolve({ kind: "unavailable", alive: true });
      }}
      reconnect={() => Promise.resolve({ kind: "reconnected" })}
      controls={controls}
      clock={{ ...timer.clock, random: () => 0.25 }}
    />,
    { width: 80, height: 24 },
  );
  try {
    await act(async () => {
      controls.current?.setUnavailable(true);
      await setup.renderOnce();
    });
    await timer.advance(120_000);
    const gaps = attempts
      .slice(1)
      .map((at, index) => at - (attempts[index] ?? 0));
    expect(gaps.some((gap) => gap > 20_000)).toBe(true);
    expect(gaps.every((gap) => gap <= 30_000)).toBe(true);
    expect(attempts).toHaveLength(new Set(attempts).size);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

type Controls = {
  setUnavailable: (value: boolean) => void;
};

for (const alive of [true, undefined, false]) {
  test(`45-second silence is stopped only when the lease is gone (${String(alive)})`, async () => {
    const timer = testClock();
    await timer.advance(45_001);
    const controls: ControlsRef = { current: undefined };
    const setup = await testRender(
      <Harness
        rebind={() =>
          alive === undefined
            ? Promise.reject(new Error("Lease check unavailable"))
            : Promise.resolve({ kind: "unavailable", alive })
        }
        reconnect={() => Promise.resolve({ kind: "reconnected" })}
        controls={controls}
        clock={timer.clock}
        lastReplyAt={1}
        turnRunning
      />,
      { width: 100, height: 24 },
    );
    try {
      await act(async () => {
        controls.current?.setUnavailable(true);
        await setup.renderOnce();
      });
      await timer.advance(250);
      await act(() => setup.renderOnce());
      const frame = setup.captureCharFrame();
      expect(frame).toContain(
        alive === false ? "The service stopped" : "The service is busy",
      );
      expect(frame).not.toContain(
        alive === false ? "The service is busy" : "The service stopped",
      );
    } finally {
      act(() => {
        setup.renderer.destroy();
      });
    }
  });
}

type ControlsRef = { current: Controls | undefined };

function Harness({
  rebind,
  reconnect,
  controls,
  clock,
  lastReplyAt,
  turnRunning,
  windowCheck,
  onView,
}: Readonly<{
  rebind: (signal: AbortSignal, restart?: boolean) => Promise<ServiceRebind>;
  reconnect: () => Promise<ParakeetReconnectOutcome>;
  controls: ControlsRef;
  clock: RecoveryClock;
  lastReplyAt?: number;
  turnRunning?: boolean;
  windowCheck?: () => Promise<boolean>;
  onView?: (view: ServiceRecoveryView | undefined) => void;
}>) {
  const [unavailable, setUnavailable] = useState(false);
  controls.current = { setUnavailable };
  const { colors } = useTerminalTheme("mocha");
  const view = useServiceRecovery({
    observation: unavailable ? "unavailable" : "live",
    reconnect,
    onObservationUnavailable: windowCheck,
    rebindService: rebind,
    clock,
    lastReplyAt,
    turnRunning,
  });
  onView?.(view);
  return view === undefined ? (
    <text>connected</text>
  ) : (
    <DialogSurface colors={colors} onClose={() => undefined}>
      <ServiceRecoveryContent
        viewport={{ width: 80, height: 24 }}
        view={view}
        colors={colors}
        onClose={() => undefined}
      />
    </DialogSurface>
  );
}

async function mount(
  rebind: (signal: AbortSignal, restart?: boolean) => Promise<ServiceRebind>,
  reconnect: () => Promise<ParakeetReconnectOutcome>,
) {
  const controls: ControlsRef = { current: undefined };
  const timer = testClock();
  const setup = await testRender(
    <Harness
      rebind={rebind}
      reconnect={reconnect}
      controls={controls}
      clock={timer.clock}
    />,
    { width: 80, height: 24 },
  );
  const settle = async (milliseconds: number) => {
    await timer.advance(milliseconds);
    await act(async () => setup.renderOnce());
  };
  const lose = () =>
    act(async () => {
      controls.current?.setUnavailable(true);
      await setup.renderOnce();
    });
  const heal = () =>
    act(async () => {
      controls.current?.setUnavailable(false);
      await setup.renderOnce();
    });
  return { setup, settle, lose, heal };
}

test("a connection that comes back within the delay shows nothing", async () => {
  const rebound: ServiceRebind = { kind: "rebound" };
  let attempts = 0;
  const { setup, settle, lose, heal } = await mount(
    () => Promise.resolve(rebound),
    () => {
      attempts += 1;
      return Promise.resolve({ kind: "reconnected" });
    },
  );
  try {
    await lose();
    await settle(500);
    expect(setup.captureCharFrame()).not.toContain("Reconnecting");
    // Healed by the first attempt, before the overlay's delay.
    await heal();
    await settle(30_000);
    expect(attempts).toBeGreaterThan(0);
    expect(setup.captureCharFrame()).not.toContain("Reconnecting");
    expect(setup.captureCharFrame()).toContain("connected");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("a stopped service offers restart after the appearance delay, and successful rebind removes it", async () => {
  let serviceBack = false;
  const { setup, settle, lose, heal } = await mount(
    () =>
      Promise.resolve(
        serviceBack
          ? { kind: "rebound" }
          : { kind: "unavailable", alive: false },
      ),
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(999);
    expect(setup.captureCharFrame()).not.toContain("Reconnecting");
    await settle(1);
    expect(setup.captureCharFrame()).toContain("The service stopped");
    expect(setup.captureCharFrame()).toContain("Restart the service");
    serviceBack = true;
    await settle(200);
    await heal();
    await settle(50);
    expect(setup.captureCharFrame()).not.toContain("Reconnecting");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("a service that stays away gives plain recovery guidance", async () => {
  const { setup, settle, lose } = await mount(
    () => Promise.resolve({ kind: "unavailable", alive: false }),
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(29_999);
    expect(setup.captureCharFrame()).not.toContain("not answering");
    await settle(1);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The service stopped");
    expect(frame).toContain("Restart the service");
    expect(frame).not.toContain("Trying to reconnect");
    expect(frame).not.toContain("`");
    expect(frame).not.toContain("Reconnecting to the service");
    await record("4-service-down-30s.txt", frame);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("a stalled watch with a living service reports busy, not stopped", async () => {
  const { setup, settle, lose } = await mount(
    () => Promise.resolve({ kind: "unavailable", alive: true }),
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(40_000);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("The service is busy (no reply for 40s)");
    expect(frame).toContain("Your conversation will resume");
    expect(frame).not.toContain("Your draft stays here");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("a rebind that fails says why and keeps retrying", async () => {
  let attempts = 0;
  const { setup, settle, lose } = await mount(
    () => {
      attempts += 1;
      return Promise.reject(new Error("Selection temporarily unavailable"));
    },
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(30_000);
    expect(setup.captureCharFrame()).toContain(
      "Selection temporarily unavailable",
    );
    expect(attempts).toBeGreaterThan(3);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

for (const name of ["LocalServiceUpdated", "LocalServiceIncompatible"]) {
  test(
    name + " stops retrying and shows only the restart instruction",
    async () => {
      let attempts = 0;
      const message = "The Fungi service was updated. Restart this window.";
      const { setup, settle, lose } = await mount(
        () => {
          attempts += 1;
          const error = new Error(message);
          error.name = name;
          return Promise.reject(error);
        },
        () => Promise.resolve({ kind: "reconnected" }),
      );
      try {
        await lose();
        await settle(250);
        expect(setup.captureCharFrame()).toContain(message);
        await settle(60_000);
        expect(attempts).toBe(1);
        const frame = setup.captureCharFrame();
        expect(frame).toContain(message);
        expect(frame).not.toContain("Your draft stays here");
        expect(frame).not.toContain("Reconnecting to the service");
        expect(frame).not.toContain("not answering");
        await record(`5-${name}.txt`, frame);
      } finally {
        act(() => {
          setup.renderer.destroy();
        });
      }
    },
  );
}

function ObservedRecovery({
  clock,
  rebind,
  onOutcome,
}: Readonly<{
  clock: RecoveryClock;
  rebind: (signal: AbortSignal, restart?: boolean) => Promise<ServiceRebind>;
  onOutcome: (outcome: ParakeetReconnectOutcome) => void;
}>) {
  const status = useStatus();
  const reconnect = useCallback(async () => {
    const outcome = await status.reconnect();
    onOutcome(outcome);
    return outcome;
  }, [status.reconnect, onOutcome]);
  const view = useServiceRecovery({
    observation: status.observation.status,
    reconnect,
    onObservationUnavailable: undefined,
    rebindService: rebind,
    clock,
  });
  const { colors } = useTerminalTheme("mocha");
  return (
    <>
      <text>{status.observation.status}</text>
      {view === undefined ? null : (
        <DialogSurface colors={colors} onClose={() => undefined}>
          <ServiceRecoveryContent
            viewport={{ width: 80, height: 24 }}
            view={view}
            colors={colors}
            onClose={() => undefined}
          />
        </DialogSurface>
      )}
    </>
  );
}

test("real controller opening retains outage recovery until a fresh snapshot", async () => {
  type Watch = Awaited<ReturnType<ParakeetSession["watch"]>>;
  const opens: PromiseWithResolvers<Watch>[] = [];
  const snapshot: SessionSnapshot = {
    sessionId: "recovery",
    cursor: null,
    hasMore: false,
    messages: [],
    toolOutput: [],
    progress: null,
    activity: idleActivity,
    terminals: [],
    extensions: {},
    attention: [],
    pending: { total: 0, prompts: [], hasMore: false },
  };
  let closes = 0;
  function watch() {
    const frame = Promise.withResolvers<IteratorResult<SessionFrame>>();
    const value: Watch = {
      snapshot,
      changes: {
        [Symbol.asyncIterator]: () => ({ next: () => frame.promise }),
      },
      close: () => {
        closes += 1;
        frame.resolve({ done: true, value: undefined });
        return Promise.resolve();
      },
    };
    return {
      value,
      lose: () => {
        frame.reject(new Error("Service disconnected"));
      },
    };
  }
  const session: ParakeetSession = {
    address: "fixture://recovery",
    read: () => Promise.resolve(snapshot),
    watch: () => {
      const open = Promise.withResolvers<Watch>();
      opens.push(open);
      return open.promise;
    },
    extension: () => ({
      call: () => Promise.reject(new Error("Unused extension")),
    }),
    command: (): Promise<never> => Promise.reject(new Error("Unused command")),
    withdraw: (): Promise<never> =>
      Promise.reject(new Error("Unused withdrawal")),
    latestPending: (): Promise<never> =>
      Promise.reject(new Error("Unused pending lookup")),
  };
  const timer = testClock();
  const queryClient = createQueryClient();
  const failed = Promise.withResolvers<undefined>();
  const outcomes: ParakeetReconnectOutcome[] = [];
  const onOutcome = (outcome: ParakeetReconnectOutcome) => {
    outcomes.push(outcome);
    if (outcome.kind === "failed") failed.resolve(undefined);
  };
  const signals: AbortSignal[] = [];
  const rebind = (signal: AbortSignal): Promise<ServiceRebind> => {
    signals.push(signal);
    return Promise.resolve({ kind: "rebound" });
  };
  const setup = await testRender(
    <QueryClientProvider client={queryClient}>
      <ParakeetProvider session={session}>
        <ObservedRecovery
          clock={timer.clock}
          rebind={rebind}
          onOutcome={onOutcome}
        />
      </ParakeetProvider>
    </QueryClientProvider>,
    { width: 80, height: 24 },
  );
  const flush = () =>
    act(async () => {
      // Flush the maintained query observer's scheduled notifications.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await setup.renderOnce();
    });
  const observe = async (status: "live" | "connecting" | "unavailable") => {
    // Query notifications and React's subscription update occupy separate
    // turns. Await the actual controller state, not one assumed flush turn.
    for (let turn = 0; turn < 100; turn += 1) {
      await flush();
      if (setup.captureCharFrame().startsWith(status)) return;
    }
    expect(setup.captureCharFrame().startsWith(status)).toBe(true);
  };
  // Await the actual open, not an assumed number of turns: the controller's
  // reopen and the Session's own reopen are separate asynchronous paths.
  const opened = async (count: number) => {
    for (let turn = 0; turn < 100 && opens.length < count; turn += 1)
      await flush();
    expect(opens.length).toBeGreaterThanOrEqual(count);
  };
  let answered = 1; // opens[0] is the live watch the test loses
  try {
    await flush();
    expect(opens).toHaveLength(1);
    await timer.advance(30_000);
    await flush();
    expect(signals).toHaveLength(0);
    expect(setup.captureCharFrame()).not.toContain("Your draft stays here");
    const first = watch();
    opens[0]?.resolve(first.value);
    await observe("live");
    expect(setup.captureCharFrame()).toContain("live");
    first.lose();
    await observe("unavailable");
    expect(setup.captureCharFrame()).toContain("unavailable");
    await timer.advance(250);
    await observe("connecting");
    expect(opens).toHaveLength(2);
    expect(setup.captureCharFrame()).toContain("connecting");
    await timer.advance(750);
    await flush();
    expect(setup.captureCharFrame()).toContain("Reconnecting to the service");
    expect(signals[0]?.aborted).toBe(false);
    await timer.advance(29_000);
    await flush();
    expect(setup.captureCharFrame()).toContain("The service is busy");
    // The real controller deadline must return to unavailable, allowing retry.
    // "unavailable" is only a moment here: the Session reopens by itself as soon
    // as the deadline fires, so the failed outcome is the durable signal.
    await failed.promise;
    expect(outcomes).toContainEqual({
      kind: "failed",
      cause: "This conversation didn't load within 10 seconds. Reload the page",
    });
    await timer.advance(500);
    // The timed-out attempt reopens by itself and the controller retries, as
    // two asynchronous paths; whether the retry joins the reopen or supersedes
    // it depends on which reaches the query first. Either way exactly one watch
    // is current, and the rest were cancelled. So answer each open as it
    // appears: a snapshot from a cancelled watch must not heal this outage,
    // and the current watch's snapshot must.
    await opened(3);
    expect(setup.captureCharFrame()).toContain("The service is busy");
    const isLive = () => {
      const frame = setup.captureCharFrame();
      return (
        frame.startsWith("live") && !frame.includes("Your draft stays here")
      );
    };
    for (let turn = 0; turn < 100 && !isLive(); turn += 1) {
      if (answered < opens.length) {
        opens[answered]?.resolve(watch().value);
        answered += 1;
      }
      await flush();
      // Only the newest open can heal; any older one is a cancelled watch.
      if (!isLive() && answered < opens.length)
        expect(setup.captureCharFrame()).toContain("The service is busy");
    }
    await waitForFrame(setup, (frame) => frame.startsWith("live"));
    expect(setup.captureCharFrame()).toContain("live");
    expect(setup.captureCharFrame()).not.toContain("Your draft stays here");
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    const attempts = signals.length;
    await timer.advance(60_000);
    await flush();
    expect(signals).toHaveLength(attempts);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
    queryClient.clear();
  }
  // Every watch the test answered was closed, whichever way the reopens raced.
  expect(closes).toBe(answered);
});

test("a service returning after 35 seconds is retried within the existing maximum backoff", async () => {
  let serviceBack = false;
  let reconnects = 0;
  const { setup, settle, lose, heal } = await mount(
    () =>
      Promise.resolve(
        serviceBack
          ? { kind: "rebound" }
          : { kind: "unavailable", alive: false },
      ),
    () => {
      reconnects++;
      return Promise.resolve({ kind: "reconnected" });
    },
  );
  try {
    await lose();
    await settle(35_000);
    expect(setup.captureCharFrame()).toContain("The service stopped");
    expect(reconnects).toBe(0);
    serviceBack = true;
    await settle(30_000);
    expect(reconnects).toBe(1);
    await heal();
    await waitForFrame(setup, (frame) => frame.includes("connected"));
    expect(setup.captureCharFrame()).toContain("connected");
    expect(setup.captureCharFrame()).not.toContain("The service stopped");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("restart input coalesces while one service recovery is in flight", async () => {
  const pending = Promise.withResolvers<ServiceRebind>();
  let restarts = 0;
  let active = 0;
  let peak = 0;
  const { setup, settle, lose } = await mount(
    (_signal, restart) => {
      active++;
      peak = Math.max(peak, active);
      if (restart) {
        restarts++;
        return pending.promise.finally(() => {
          active--;
        });
      }
      active--;
      return Promise.resolve({ kind: "unavailable", alive: false });
    },
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(30_000);
    await act(async () => {
      setup.mockInput.pressEnter();
      setup.mockInput.pressEnter();
      setup.mockInput.pressEnter();
      await setup.renderOnce();
    });
    expect(restarts).toBe(1);
    await settle(120_000);
    expect(peak).toBe(1);
    expect(restarts).toBe(1);
    pending.resolve({ kind: "unavailable", alive: false });
    await act(async () => setup.renderOnce());
  } finally {
    pending.resolve({ kind: "unavailable", alive: false });
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("restart input queued during an automatic probe runs next without overlap", async () => {
  const probe = Promise.withResolvers<ServiceRebind>();
  let probes = 0;
  let restarts = 0;
  let active = 0;
  let peak = 0;
  const { setup, settle, lose } = await mount(
    (_signal, restart) => {
      active++;
      peak = Math.max(peak, active);
      if (restart) {
        restarts++;
        active--;
        return Promise.resolve({ kind: "rebound" });
      }
      probes++;
      if (probes === 2)
        return probe.promise.finally(() => {
          active--;
        });
      active--;
      return Promise.resolve({ kind: "unavailable", alive: false });
    },
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(1_000);
    expect(probes).toBe(2);
    await act(async () => {
      setup.mockInput.pressEnter();
      await setup.renderOnce();
    });
    expect(restarts).toBe(0);
    probe.resolve({ kind: "unavailable", alive: false });
    await act(async () => {
      await setup.renderOnce();
    });
    expect(restarts).toBe(1);
    expect(peak).toBe(1);
  } finally {
    probe.resolve({ kind: "unavailable", alive: false });
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("one recovery choice advertises only its available shortcut", async () => {
  const { setup, settle, lose } = await mount(
    () => Promise.resolve({ kind: "unavailable", alive: false }),
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(1_000);
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Enter restart");
    expect(frame).toContain("Esc back to draft");
    expect(frame).toContain("1 pick");
    expect(frame).not.toContain("1–9");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("Enter shows Restarting until the attempt fails, then allows a retry", async () => {
  const pending = Promise.withResolvers<ServiceRebind>();
  let restarts = 0;
  const { setup, settle, lose, heal } = await mount(
    (_signal, restart) => {
      if (!restart)
        return Promise.resolve({ kind: "unavailable", alive: false });
      restarts += 1;
      return restarts === 1
        ? pending.promise
        : Promise.resolve({ kind: "rebound" });
    },
    () => Promise.resolve({ kind: "reconnected" }),
  );
  try {
    await lose();
    await settle(1_000);
    await act(async () => {
      setup.mockInput.pressEnter();
      await setup.renderOnce();
    });
    await waitForFrame(setup, (frame) => frame.includes("Restarting…"));
    expect(setup.captureCharFrame()).toContain("Restarting…");
    expect(setup.captureCharFrame()).not.toContain("Restart the service");
    await settle(5_000);
    expect(setup.captureCharFrame()).toContain("Restarting…");
    expect(restarts).toBe(1);
    await act(async () => {
      pending.reject(
        new Error(
          "The operating system refused permission to start the service.",
        ),
      );
      await setup.renderOnce();
    });
    await settle(0);
    await waitForFrame(setup, (frame) => frame.includes("refused permission"));
    expect(setup.captureCharFrame()).toContain("refused permission");
    expect(setup.captureCharFrame()).toContain("Restart the service");
    await act(async () => {
      setup.mockInput.pressEnter();
      await setup.renderOnce();
    });
    expect(restarts).toBe(2);
    await heal();
    await settle(0);
    expect(setup.captureCharFrame()).toContain("connected");
  } finally {
    pending.resolve({ kind: "unavailable", alive: false });
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("unchanged stopped facts retain the same published view across ticks and probes", async () => {
  const timer = testClock();
  const controls: ControlsRef = { current: undefined };
  let latest: ServiceRecoveryView | undefined;
  const setup = await testRender(
    <Harness
      rebind={() => Promise.resolve({ kind: "unavailable", alive: false })}
      reconnect={() => Promise.resolve({ kind: "reconnected" })}
      controls={controls}
      clock={timer.clock}
      onView={(view) => {
        latest = view;
      }}
    />,
    { width: 80, height: 24 },
  );
  try {
    await act(async () => {
      controls.current?.setUnavailable(true);
      await setup.renderOnce();
    });
    await timer.advance(1_000);
    await act(async () => setup.renderOnce());
    expect(latest?.phase).toBe("stuck");
    const stopped = latest;
    await timer.advance(40_000);
    await act(async () => setup.renderOnce());
    expect(latest === stopped).toBe(true);
    expect(setup.captureCharFrame()).toContain("The service stopped");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

for (const state of ["checking", "externalReplace", "installed"] as const)
  test(`recovery reads the terminal update lifecycle (${state})`, async () => {
    const timer = testClock();
    const controls: ControlsRef = { current: undefined };
    const lifecycle = createUpdateLifecycle(() => true, timer.clock);
    lifecycle.send({ type: "noticeInstalled", version: "1.1.0" });
    if (state === "checking") void lifecycle.request();
    if (state === "externalReplace")
      lifecycle.send({
        type: "observationLost",
        installedBuildChanged: true,
        now: 0,
        version: "1.1.0",
      });
    let view: ServiceRecoveryView | undefined;
    const setup = await testRender(
      <TerminalUpdateContext.Provider
        value={{
          subscribe: lifecycle.subscribe,
          read: () => updatePresentation(lifecycle.read()),
        }}
      >
        <Harness
          controls={controls}
          clock={timer.clock}
          rebind={() => Promise.resolve({ kind: "unavailable", alive: false })}
          reconnect={() =>
            Promise.resolve({ kind: "failed", cause: "offline" })
          }
          onView={(next) => {
            view = next;
          }}
        />
      </TerminalUpdateContext.Provider>,
      { width: 100, height: 24 },
    );
    try {
      await act(async () => {
        controls.current?.setUnavailable(true);
        await setup.renderOnce();
      });
      await timer.advance(state === "externalReplace" ? 29_000 : 31_000);
      await act(() => setup.renderOnce());
      expect(view?.phase).toBe(state === "installed" ? "stuck" : "restarting");
      const frame = setup.captureCharFrame();
      if (state !== "installed") {
        expect(frame).not.toContain("The service stopped");
        expect(frame).not.toContain("Restart the service");
        expect(frame).not.toContain("Reconnecting to the service");
        expect(frame).toContain(
          state === "checking" ? "Restarting to update" : "Fungi is updating",
        );
      }
      if (state === "externalReplace") {
        await timer.advance(2_000);
        await act(() => setup.renderOnce());
        expect(view?.phase).toBe("stuck");
        expect(setup.captureCharFrame()).toContain("The service stopped");
      }
    } finally {
      lifecycle.dispose();
      act(() => {
        setup.renderer.destroy();
      });
    }
  });
test("an idle pane ignores a stale last reply until the loss is one second old", async () => {
  const timer = testClock();
  await timer.advance(100_000);
  const controls: ControlsRef = { current: undefined };
  let view: ServiceRecoveryView | undefined;
  const setup = await testRender(
    <Harness
      controls={controls}
      clock={timer.clock}
      lastReplyAt={1}
      rebind={() => Promise.resolve({ kind: "unavailable", alive: false })}
      reconnect={() => Promise.resolve({ kind: "failed", cause: "offline" })}
      onView={(next) => {
        view = next;
      }}
    />,
    { width: 100, height: 24 },
  );
  try {
    await act(async () => {
      controls.current?.setUnavailable(true);
      await setup.renderOnce();
    });
    await timer.advance(999);
    expect(view).toBeUndefined();
    await timer.advance(1);
    expect(view?.phase).toBe("stuck");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("classifying a lost window stays quiet until classified, bounded by the stuck timeout", async () => {
  const timer = testClock();
  const controls: ControlsRef = { current: undefined };
  const classification = Promise.withResolvers<boolean>();
  let view: ServiceRecoveryView | undefined;
  const setup = await testRender(
    <Harness
      controls={controls}
      clock={timer.clock}
      windowCheck={() => classification.promise}
      rebind={() => Promise.resolve({ kind: "unavailable", alive: false })}
      reconnect={() => Promise.resolve({ kind: "failed", cause: "offline" })}
      onView={(next) => {
        view = next;
      }}
    />,
    { width: 100, height: 24 },
  );
  try {
    await act(async () => {
      controls.current?.setUnavailable(true);
      await setup.renderOnce();
    });
    await timer.advance(1_001);
    expect(view).toBeUndefined();
    await timer.advance(29_000);
    expect(view?.phase).toBe("stuck");
    await act(async () => {
      classification.resolve(false);
      await setup.renderOnce();
    });
    expect(view?.phase).toBe("stuck");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});
