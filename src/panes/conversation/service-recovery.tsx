import { useTerminalUpdateStatus } from "../../button/index.js";
import type {
  ParakeetObservation,
  ParakeetReconnectOutcome,
} from "@fungi.computer/parakeet/headless";
import { useEffect, useRef, useState } from "react";
import {
  Picker,
  ModalHeader,
  modalContentWidth,
  type PaneViewport,
  reportFailure,
  type ModalContent,
  type ServiceRebind,
  type TuiPresentation,
} from "../../button/index.js";

export type ServiceRecoveryTiming = Readonly<{
  /** The first attempt to heal a lost connection; later ones double the wait. */
  firstAttemptAfterMs: number;
  /** A lost connection shorter than this shows nothing. */
  appearAfterMs: number;
  /** After this long, the recovery notice stops promising and says what to do. */
  stuckAfterMs: number;
  /** Retries back off up to this. */
  maxRetryDelayMs: number;
}>;

/** Injectable timer boundary; production uses the platform timers. */
export type RecoveryClock = Readonly<{
  schedule: (callback: () => void, milliseconds: number) => () => void;
  now: () => number;
  random: () => number;
}>;

const recoveryClock: RecoveryClock = {
  now: Date.now,
  random: Math.random,
  schedule(callback, milliseconds) {
    const timer = setTimeout(callback, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  },
};

const serviceRecoveryTiming: ServiceRecoveryTiming = {
  firstAttemptAfterMs: 250,
  appearAfterMs: 1_000,
  stuckAfterMs: 30_000,
  maxRetryDelayMs: 30_000,
};

/** What the pane shows while its service connection is being recovered. */
export type ServiceRecoveryView =
  | Readonly<{ phase: "incompatible"; message: string }>
  | Readonly<{ phase: "reconnecting" }>
  | Readonly<{ phase: "restarting"; message?: string }>
  | Readonly<{
      phase: "stuck";
      alive: boolean | undefined;
      seconds: number;
      lastError: string | undefined;
      restart?: (() => void) | undefined;
    }>;

/**
 * Recover a lost Session observation. It re-reads service.json (the service
 * may be back on a new port), reopens the observation, and backs off between
 * attempts. The view appears only once the loss has lasted `appearAfterMs`,
 * so a blip that heals sooner shows nothing.
 */
export function useServiceRecovery(
  input: Readonly<{
    observation: ParakeetObservation["status"];
    reconnect: () => Promise<ParakeetReconnectOutcome>;
    /** Resolves true when the pane was replaced and recovery is moot. */
    onObservationUnavailable: (() => boolean | Promise<boolean>) | undefined;
    rebindService:
      | ((signal: AbortSignal, restart?: boolean) => Promise<ServiceRebind>)
      | undefined;
    timing?: ServiceRecoveryTiming | undefined;
    clock?: RecoveryClock | undefined;
    /** Latest successful connect or delivered frame, from the watch's cache. */
    lastReplyAt?: number | undefined;
    turnRunning?: boolean | undefined;
  }>,
): ServiceRecoveryView | undefined {
  const {
    observation,
    reconnect,
    onObservationUnavailable,
    rebindService,
    timing = serviceRecoveryTiming,
    clock = recoveryClock,
    lastReplyAt,
    turnRunning = false,
  } = input;
  const presentation = useTerminalUpdateStatus();
  const lossStarted = useRef<number | undefined>(undefined);
  const [view, setView] = useState<ServiceRecoveryView>();
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    // Opening a replacement watch is not recovery: only its valid snapshot
    // makes the observation live. Initial startup alone is not an outage.
    if (observation === "unavailable") {
      lossStarted.current ??= clock.now();
      setRecovering(true);
    } else if (observation === "live") {
      lossStarted.current = undefined;
      setRecovering(false);
    }
  }, [observation, clock]);
  useEffect(() => {
    if (!recovering) return;
    const cancellation = new AbortController();
    const isCurrent = () => !cancellation.signal.aborted;
    let lastError: string | undefined;
    let alive: boolean | undefined;
    let terminalMessage: string | undefined;
    let checkingWindow = onObservationUnavailable !== undefined;
    const lostAt =
      turnRunning && lastReplyAt !== undefined && lastReplyAt > 0
        ? lastReplyAt
        : (lossStarted.current ?? clock.now());
    const alreadySilentFor = Math.max(0, clock.now() - lostAt);
    let shown = alreadySilentFor >= timing.appearAfterMs;
    let stuck = alreadySilentFor >= timing.stuckAfterMs;
    const publish = () => {
      const next: ServiceRecoveryView | undefined =
        terminalMessage !== undefined
          ? { phase: "incompatible", message: terminalMessage }
          : !shown || (checkingWindow && !stuck)
            ? undefined
            : restarting || restartRequested
              ? { phase: "restarting" }
              : stuck
                ? {
                    phase: "stuck",
                    alive,
                    // A stopped owner has no changing elapsed-time readout.
                    seconds:
                      alive === false
                        ? 0
                        : Math.max(
                            0,
                            Math.floor((clock.now() - lostAt) / 1_000),
                          ),
                    lastError,
                    restart:
                      alive === false && rebindService !== undefined
                        ? requestRestart
                        : undefined,
                  }
                : { phase: "reconnecting" };
      setView((previous) => {
        if (previous?.phase !== next?.phase) return next;
        if (next === undefined) return previous;
        if (next.phase === "incompatible")
          return previous?.phase === "incompatible" &&
            previous.message === next.message
            ? previous
            : next;
        if (next.phase === "stuck")
          return previous?.phase === "stuck" &&
            previous.alive === next.alive &&
            previous.seconds === next.seconds &&
            previous.lastError === next.lastError &&
            previous.restart === next.restart
            ? previous
            : next;
        return previous;
      });
    };
    let attempts = 0;
    let attempting = false;
    let restartRequested = false;
    // Input callbacks can enqueue while recover is suspended at an await.
    const hasQueuedRestart = () => restartRequested;
    let restarting = false;
    const requestRestart = () => {
      if (!isCurrent() || restarting || restartRequested) return;
      restartRequested = true;
      publish();
      cancelRetry?.();
      if (!attempting) void recover();
    };
    let cancelRetry: (() => void) | undefined;
    const recover = async (): Promise<void> => {
      if (!isCurrent() || attempting) return;
      attempting = true;
      const restart = restartRequested;
      restarting = restart;
      restartRequested = false;
      checkingWindow = true;
      publish();
      try {
        let replaced: boolean | undefined;
        try {
          replaced = await onObservationUnavailable?.();
        } finally {
          checkingWindow = false;
        }
        if (!isCurrent() || replaced) return;
        publish();
        const rebound = await rebindService?.(cancellation.signal, restart);
        if (!isCurrent()) return;
        if (rebound?.kind === "unavailable") {
          alive = rebound.alive;
          if (!alive) stuck = true;
        } else {
          if (rebound?.kind === "rebound") alive = true;
          const outcome = await reconnect();
          if (outcome.kind === "reconnected" || !isCurrent()) return;
          lastError = outcome.kind === "failed" ? outcome.cause : undefined;
        }
      } catch (cause) {
        reportFailure("session-observation-recovery", cause);
        if (!isCurrent()) return;
        // The service owner supplies typed errors. Do not infer compatibility
        // from prose (or retry a window whose loaded protocol cannot work).
        if (
          cause instanceof Error &&
          (cause.name === "LocalServiceUpdated" ||
            cause.name === "LocalServiceIncompatible")
        ) {
          terminalMessage = cause.message;
          cancelAppear();
          cancelGiveUp();
          publish();
          return;
        }
        lastError = cause instanceof Error ? cause.message : String(cause);
      } finally {
        attempting = false;
        restarting = false;
      }
      publish();
      if (hasQueuedRestart()) {
        void recover();
        return;
      }
      schedule();
    };
    function schedule() {
      const base = Math.min(
        timing.firstAttemptAfterMs * 2 ** attempts,
        timing.maxRetryDelayMs,
      );
      const wait = Math.min(
        timing.maxRetryDelayMs,
        base * (0.8 + 0.4 * clock.random()),
      );
      attempts += 1;
      cancelRetry = clock.schedule(() => {
        void recover();
      }, wait);
    }
    schedule();
    const cancelAppear = clock.schedule(
      () => {
        shown = true;
        publish();
      },
      Math.max(0, timing.appearAfterMs - alreadySilentFor),
    );
    const cancelGiveUp = clock.schedule(
      () => {
        shown = true;
        stuck = true;
        publish();
      },
      Math.max(0, timing.stuckAfterMs - alreadySilentFor),
    );
    const tick = () => {
      if (!isCurrent()) return;
      if (stuck && alive !== false) publish();
      cancelTick = clock.schedule(tick, 1_000);
    };
    let cancelTick = clock.schedule(tick, 1_000);
    return () => {
      cancellation.abort();
      cancelAppear();
      cancelGiveUp();
      cancelRetry?.();
      cancelTick();
      setView(undefined);
    };
  }, [
    recovering,
    reconnect,
    onObservationUnavailable,
    rebindService,
    timing,
    clock,
    lastReplyAt,
    turnRunning,
    presentation,
  ]);
  return presentation === undefined
    ? view
    : {
        phase: "restarting",
        message:
          presentation === "updating"
            ? "Fungi is updating…"
            : "Restarting to update…",
      };
}

/** Recovery content uses the workspace dialog owner for focus and dismissal. */
export function ServiceRecoveryContent({
  view,
  colors,
  viewport,
  onClose,
}: Readonly<{
  view: ServiceRecoveryView;
  viewport: PaneViewport;
  colors: TuiPresentation["colors"];
  onClose: () => void;
}>) {
  const content: ModalContent =
    view.phase === "incompatible"
      ? { title: "Can't use the service", summary: view.message }
      : view.phase === "restarting"
        ? {
            title: view.message ?? "Restarting…",
            summary: "Your conversation will resume; your draft is kept.",
          }
        : view.phase === "reconnecting"
          ? {
              title: "Reconnecting to the service",
              summary: "Your conversation will resume.",
            }
          : {
              title:
                view.alive === false
                  ? "The service stopped"
                  : `The service is busy (no reply for ${String(view.seconds)}s)`,
              summary:
                view.alive === false
                  ? view.restart === undefined
                    ? "Run fungi resume in another terminal to restart the service. Your draft stays here."
                    : "The local service is no longer running. Restart it to continue; your draft stays here."
                  : "Your conversation will resume; your draft is kept.",
              facts:
                view.lastError === undefined
                  ? []
                  : [{ label: "Error", value: view.lastError }],
            };
  return (
    <box flexDirection="column">
      <ModalHeader
        content={content}
        colors={colors}
        width={modalContentWidth(viewport.width)}
        compact={viewport.height < 14}
        full
      />
      {view.phase === "stuck" && view.restart !== undefined ? (
        <Picker
          colors={colors}
          choices={[{ name: "Restart the service" }]}
          hints={[
            { keys: "Enter", label: "restart", priority: 0 },
            { keys: "Esc", label: "back to draft", priority: 1 },
          ]}
          onSelect={view.restart}
          onCancel={onClose}
        />
      ) : null}
    </box>
  );
}
