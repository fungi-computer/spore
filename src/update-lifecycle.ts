import semver from "semver";
import type { InstalledUpdateRestart } from "./update-restart.js";

export type RestartHandoff = Extract<
  InstalledUpdateRestart,
  { kind: "restart" }
>;
export type RestingUpdate =
  | Readonly<{ kind: "current" }>
  | Readonly<{ kind: "available"; version: string }>
  | Readonly<{ kind: "installed"; version: string }>
  | Readonly<{ kind: "cancelled"; version: string }>;
export type UpdateProbe = Readonly<{ kind: "pending" | "running" }>;
export type UpdatePhase =
  | RestingUpdate
  | Readonly<{ kind: "serviceUpdated"; message: string }>
  | Readonly<{ kind: "serviceReady"; version: string }>
  | Readonly<{
      kind: "waitingForIdle";
      version: string;
      mode: "automatic" | "requested";
    }>
  | Readonly<{
      kind: "checking";
      probe: UpdateProbe;
      afterBusy: boolean;
      version: string;
      attempt: 1 | 2;
      mode: "automatic" | "requested";
    }>
  | Readonly<{ kind: "handingOff"; version: string; update: RestartHandoff }>
  | Readonly<{
      kind: "externalReplace";
      version: string;
      previous: RestingUpdate;
    }>
  | Readonly<{ kind: "failed"; version: string; cause: string }>;
export type UpdateLoss = Readonly<{
  kind: "checking" | "checked";
  since: number;
  deadline: number;
  message?: string;
}>;
export type UpdateLifecycle = UpdatePhase & Readonly<{ loss?: UpdateLoss }>;
const externalReplacementWaitMs = 30_000;

export type PhaseEvent =
  | Readonly<{ type: "probeStarted" }>
  | Readonly<{ type: "noticeAvailable" | "noticeInstalled"; version: string }>
  | Readonly<{ type: "restartRequested"; idle: boolean }>
  | Readonly<{ type: "automaticCheckRequested"; version: string }>
  | Readonly<{
      type:
        | "turnsBusy"
        | "turnsIdle"
        | "probeChanged"
        | "probeCurrent"
        | "probeBusy"
        | "cancel"
        | "acknowledge"
        | "observationLive";
    }>
  | Readonly<{ type: "probeIdle"; update: RestartHandoff }>
  | Readonly<{ type: "probeFailed" | "checkpointFailed"; cause: string }>
  | Readonly<{
      type: "observationLost";
      installedBuildChanged: boolean;
      now: number;
      version: string;
    }>;

/** Late probe replies are checked by the effect owner; terminal states never reopen. */
function reduceUpdatePhase(state: UpdatePhase, event: PhaseEvent): UpdatePhase {
  if (state.kind === "handingOff") return state;
  switch (event.type) {
    case "probeStarted":
      return state.kind === "checking" && state.probe.kind === "pending"
        ? { ...state, probe: { kind: "running" } }
        : state;
    case "noticeAvailable":
      return state.kind === "current" || state.kind === "available"
        ? { kind: "available", version: event.version }
        : state;
    case "noticeInstalled": {
      if (
        "version" in state &&
        state.kind !== "available" &&
        semver.compare(event.version, state.version) <= 0
      )
        return state;
      if (state.kind === "cancelled")
        return { ...state, version: event.version };
      if (state.kind === "checking")
        return state.attempt === 1
          ? {
              kind: "checking",
              probe: { kind: "pending" },
              afterBusy: state.afterBusy,
              version: event.version,
              attempt: 2,
              mode: state.mode,
            }
          : {
              kind: "failed",
              version: event.version,
              cause: "Fungi changed again while restarting. Try again.",
            };
      if (state.kind === "waitingForIdle" || state.kind === "externalReplace")
        return { ...state, version: event.version };
      return { kind: "installed", version: event.version };
    }
    case "probeChanged":
      return state.kind !== "checking"
        ? state
        : state.attempt === 1
          ? { ...state, attempt: 2, probe: { kind: "pending" } }
          : {
              kind: "failed",
              version: state.version,
              cause: "Fungi changed again while restarting. Try again.",
            };
    case "automaticCheckRequested":
      return state.kind === "current" || state.kind === "installed"
        ? {
            kind: "checking",
            probe: { kind: "pending" },
            afterBusy: false,
            version: event.version,
            attempt: 1,
            mode: "automatic",
          }
        : state;
    case "probeCurrent":
      return state.kind !== "checking"
        ? state
        : state.mode === "automatic"
          ? { kind: "current" }
          : {
              kind: "failed",
              version: state.version,
              cause: "The installed update is no longer available. Try again.",
            };
    case "restartRequested":
      return state.kind === "installed" ||
        state.kind === "failed" ||
        state.kind === "cancelled"
        ? event.idle
          ? {
              kind: "checking",
              probe: { kind: "pending" },
              afterBusy: false,
              version: state.version,
              attempt: 1,
              mode: "requested",
            }
          : {
              kind: "waitingForIdle",
              version: state.version,
              mode: "requested",
            }
        : state;
    case "turnsIdle":
      return state.kind === "waitingForIdle"
        ? {
            kind: "checking",
            probe: { kind: "pending" },
            afterBusy: true,
            version: state.version,
            attempt: 1,
            mode: state.mode,
          }
        : state;
    case "turnsBusy":
    case "probeBusy":
      return state.kind === "checking"
        ? { kind: "waitingForIdle", version: state.version, mode: state.mode }
        : state;
    case "probeIdle":
      return state.kind === "checking"
        ? { kind: "handingOff", version: state.version, update: event.update }
        : state;
    case "probeFailed":
    case "checkpointFailed":
      return state.kind === "checking"
        ? { kind: "failed", version: state.version, cause: event.cause }
        : state;
    case "cancel":
      return state.kind === "waitingForIdle" || state.kind === "checking"
        ? { kind: "cancelled", version: state.version }
        : state;
    case "acknowledge":
      return state.kind === "failed"
        ? { kind: "installed", version: state.version }
        : state;
    case "observationLost":
      return event.installedBuildChanged &&
        (state.kind === "current" ||
          state.kind === "available" ||
          state.kind === "installed" ||
          state.kind === "cancelled" ||
          (state.kind === "checking" && state.mode === "automatic"))
        ? {
            kind: "externalReplace",
            version: event.version,
            previous: state.kind === "checking" ? { kind: "current" } : state,
          }
        : state;
    case "observationLive":
      return state.kind === "externalReplace"
        ? {
            kind:
              state.previous.kind === "cancelled" ? "cancelled" : "installed",
            version: state.version,
          }
        : state;
  }
}

export type UpdateEvent =
  | PhaseEvent
  | Readonly<{ type: "lossCheckRequested"; now: number }>
  | Readonly<{ type: "serviceUpdated"; message: string }>
  | Readonly<{ type: "clock"; now: number }>
  | Readonly<{ type: "serviceIdle" }>;

export function reduceUpdate(
  state: UpdateLifecycle,
  event: UpdateEvent,
): UpdateLifecycle {
  if (
    state.kind === "handingOff" ||
    state.kind === "serviceUpdated" ||
    state.kind === "serviceReady"
  )
    return state;
  if (event.type === "serviceIdle")
    return state.kind === "checking"
      ? { kind: "serviceReady", version: state.version }
      : state;
  if (event.type === "lossCheckRequested")
    return state.loss !== undefined
      ? state
      : {
          ...state,
          loss: {
            kind: "checking",
            since: event.now,
            deadline: event.now + externalReplacementWaitMs,
          },
        };
  if (event.type === "serviceUpdated") {
    if (updatePresentation(state) === undefined)
      return { kind: "serviceUpdated", message: event.message };
    return state.loss === undefined
      ? state
      : { ...state, loss: { ...state.loss, message: event.message } };
  }
  if (event.type === "clock") {
    if (
      state.kind === "externalReplace" &&
      state.loss !== undefined &&
      event.now >= state.loss.deadline
    )
      return state.loss.message === undefined
        ? { ...state.previous, loss: state.loss }
        : { kind: "serviceUpdated", message: state.loss.message };
    return state;
  }
  if (event.type === "observationLive") {
    const { loss, ...phase } = state;
    return loss === undefined
      ? reduceUpdatePhase(state, event)
      : reduceUpdatePhase(phase, event);
  }
  const { loss: priorLoss, ...previousPhase } = state;
  const phase = reduceUpdatePhase(previousPhase, event);
  if (event.type === "observationLost") {
    const loss = state.loss ?? {
      kind: "checking" as const,
      since: event.now,
      deadline: event.now + externalReplacementWaitMs,
    };
    return { ...phase, loss: { ...loss, kind: "checked" } };
  }
  if (phase === previousPhase) return state;
  return priorLoss === undefined ? phase : { ...phase, loss: priorLoss };
}

export type UpdateLifecycleStore = Readonly<{
  read: () => UpdateLifecycle;
  subscribe: (listener: () => void) => () => void;
  send: (event: UpdateEvent) => void;
  request: () => Promise<void>;
  dispose: () => void;
}>;
export type UpdateClock = Readonly<{
  now: () => number;
  schedule: (callback: () => void, delay: number) => () => void;
}>;
const updateClock: UpdateClock = {
  now: Date.now,
  schedule: (callback, delay) => {
    const timer = setTimeout(callback, delay);
    return () => {
      clearTimeout(timer);
    };
  },
};
export function createUpdateLifecycle(
  isIdle: () => boolean = () => false,
  clock: UpdateClock = updateClock,
): UpdateLifecycleStore {
  let state: UpdateLifecycle = { kind: "current" };
  const listeners = new Set<() => void>();
  let timer: (() => void) | undefined;
  const schedule = () => {
    timer?.();
    timer = undefined;
    if (state.kind !== "externalReplace" && state.kind !== "waitingForIdle")
      return;
    const delay =
      state.kind === "externalReplace" && state.loss !== undefined
        ? Math.max(0, state.loss.deadline - clock.now())
        : 1_000;
    timer = clock.schedule(() => {
      timer = undefined;
      if (state.kind === "waitingForIdle") store.send({ type: "turnsIdle" });
      else store.send({ type: "clock", now: clock.now() });
    }, delay);
  };
  const store: UpdateLifecycleStore = {
    read: () => state,
    dispose: () => {
      timer?.();
      listeners.clear();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (event) => {
      const next = reduceUpdate(state, event);
      if (next === state) return;
      state = next;
      schedule();
      for (const listener of listeners) listener();
    },
    request: () => {
      store.send({ type: "restartRequested", idle: isIdle() });
      return new Promise<void>((resolve) => {
        const settled = () =>
          state.kind !== "checking" && state.kind !== "waitingForIdle";
        if (settled()) {
          resolve();
          return;
        }
        const unsubscribe = store.subscribe(() => {
          if (settled()) {
            unsubscribe();
            resolve();
          }
        });
      });
    },
  };
  return store;
}
export function updatePresentation(
  state: UpdateLifecycle,
): "restarting" | "updating" | undefined {
  if (
    (state.kind === "checking" &&
      state.mode === "requested" &&
      !state.afterBusy) ||
    state.kind === "handingOff"
  )
    return "restarting";
  if (state.kind === "externalReplace") return "updating";
  return undefined;
}

/** The CLI and windows share the same wait, retry, Cancel and ready transitions. */
export async function waitForServiceUpdateIdle(
  version: string,
  probe: (signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
): Promise<boolean> {
  const lifecycle = createUpdateLifecycle();
  const result = Promise.withResolvers<boolean>();
  let pending: Promise<void> | undefined;
  const abort = () => {
    lifecycle.send({ type: "cancel" });
  };
  const stop = lifecycle.subscribe(() => {
    const state = lifecycle.read();
    if (state.kind === "cancelled") result.resolve(false);
    if (state.kind === "serviceReady") result.resolve(true);
    if (state.kind !== "checking" || state.probe.kind !== "pending") return;
    lifecycle.send({ type: "probeStarted" });
    const running = lifecycle.read();
    if (running.kind !== "checking") return;
    const probeToken = running.probe;
    pending = (async () => {
      const idle = await probe(signal);
      const current = lifecycle.read();
      if (current.kind !== "checking" || current.probe !== probeToken) return;
      lifecycle.send({ type: idle ? "serviceIdle" : "probeBusy" });
    })().catch((cause: unknown) => {
      result.reject(cause);
    });
  });
  lifecycle.send({ type: "noticeInstalled", version });
  lifecycle.send({ type: "restartRequested", idle: false });
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await result.promise;
  } finally {
    signal.removeEventListener("abort", abort);
    stop();
    lifecycle.dispose();
    await pending;
  }
}
