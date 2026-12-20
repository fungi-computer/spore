import { expect, test } from "bun:test";
import {
  createUpdateLifecycle,
  reduceUpdate,
  type UpdateEvent,
  type UpdateLifecycle,
} from "../src/update-lifecycle.js";

const installed: UpdateLifecycle = { kind: "installed", version: "1.1.0" };
const checking: UpdateLifecycle = {
  kind: "checking",
  probe: { kind: "pending" },
  afterBusy: false,
  version: "1.1.0",
  attempt: 1,
  mode: "requested",
};
const update = {
  kind: "restart",
  launcher: "/new/fungi",
  session: { invocationRoot: "/project", sessionId: "saved" },
} as const;
const events: UpdateEvent[] = [
  { type: "noticeAvailable", version: "1.2.0" },
  { type: "noticeInstalled", version: "1.2.0" },
  { type: "restartRequested", idle: true },
  { type: "automaticCheckRequested", version: "1.1.0" },
  { type: "probeCurrent" },
  { type: "turnsBusy" },
  { type: "turnsIdle" },
  { type: "probeBusy" },
  { type: "probeChanged" },
  { type: "probeIdle", update },
  { type: "probeFailed", cause: "exact reason" },
  { type: "checkpointFailed", cause: "draft failed" },
  {
    type: "observationLost",
    installedBuildChanged: true,
    version: "1.1.0",
    now: 100,
  },
  { type: "observationLive" },
  { type: "clock", now: 30_100 },
  { type: "cancel" },
  { type: "acknowledge" },
];
test("notices offer available and installed updates, newest installed wins", () => {
  const available = reduceUpdate(
    { kind: "current" },
    { type: "noticeAvailable", version: "1.2.0" },
  );
  expect(available).toEqual({ kind: "available", version: "1.2.0" });
  expect(
    reduceUpdate(available, { type: "noticeInstalled", version: "1.3.0" }),
  ).toEqual({ kind: "installed", version: "1.3.0" });
  expect(
    reduceUpdate(installed, { type: "noticeInstalled", version: "1.0.0" }),
  ).toBe(installed);
});
test("a running turn drains with Cancel, then checks only when idle", () => {
  const waiting = reduceUpdate(installed, {
    type: "restartRequested",
    idle: false,
  });
  expect(waiting.kind).toBe("waitingForIdle");
  expect(reduceUpdate(waiting, { type: "cancel" })).toEqual({
    kind: "cancelled",
    version: "1.1.0",
  });
  expect(reduceUpdate(waiting, { type: "restartRequested", idle: true })).toBe(
    waiting,
  );
  expect(reduceUpdate(waiting, { type: "turnsIdle" })).toEqual({
    ...checking,
    afterBusy: true,
  });
  expect(reduceUpdate(checking, { type: "probeBusy" })).toEqual(waiting);
});
test("checking is single flight and handoff ignores every event", () => {
  expect(reduceUpdate(checking, { type: "restartRequested", idle: true })).toBe(
    checking,
  );
  const handingOff = reduceUpdate(checking, { type: "probeIdle", update });
  expect(handingOff).toEqual({ kind: "handingOff", version: "1.1.0", update });
  for (const event of events)
    expect(reduceUpdate(handingOff, event)).toBe(handingOff);
});
test("a moving installation retries once and then fails with a bounded cause", () => {
  const retry = reduceUpdate(checking, {
    type: "noticeInstalled",
    version: "1.2.0",
  });
  expect(retry).toEqual({
    kind: "checking",
    probe: { kind: "pending" },
    afterBusy: false,
    version: "1.2.0",
    attempt: 2,
    mode: "requested",
  });
  expect(
    reduceUpdate(retry, { type: "noticeInstalled", version: "1.3.0" }),
  ).toEqual({
    kind: "failed",
    version: "1.3.0",
    cause: "Fungi changed again while restarting. Try again.",
  });
  expect(
    reduceUpdate(reduceUpdate(checking, { type: "probeChanged" }), {
      type: "probeChanged",
    }).kind,
  ).toBe("failed");
});
for (const type of ["probeFailed", "checkpointFailed"] as const)
  test(`${type} preserves the exact cause and permits Retry`, () => {
    const failed = reduceUpdate(checking, {
      type,
      cause: "reason exactly as supplied",
    });
    expect(failed).toEqual({
      kind: "failed",
      version: "1.1.0",
      cause: "reason exactly as supplied",
    });
    expect(
      reduceUpdate(failed, { type: "restartRequested", idle: true }),
    ).toEqual(checking);
  });
test("external replacement is bounded, restores its previous state, and keeps the restart offer on recovery", () => {
  const lost = {
    type: "observationLost",
    installedBuildChanged: true,
    now: 100,
    version: "1.1.0",
  } as const;
  const external = reduceUpdate(installed, lost);
  expect(external.kind).toBe("externalReplace");
  expect(reduceUpdate(external, { type: "clock", now: 30_100 })).toMatchObject(
    installed,
  );
  expect(reduceUpdate(external, { type: "observationLive" })).toEqual(
    installed,
  );
  expect(
    reduceUpdate(installed, { ...lost, installedBuildChanged: false }),
  ).toMatchObject(installed);
});
test("the store settles both presses on Cancel and starts only one check", async () => {
  const store = createUpdateLifecycle(() => false);
  store.send({ type: "noticeInstalled", version: "1.1.0" });
  const first = store.request();
  const second = store.request();
  let probes = 0;
  const stop = store.subscribe(() => {
    if (store.read().kind === "checking") probes++;
  });
  store.send({ type: "turnsIdle" });
  expect(probes).toBe(1);
  store.send({ type: "probeBusy" });
  store.send({ type: "cancel" });
  await Promise.all([first, second]);
  stop();
  expect(store.read()).toEqual({ kind: "cancelled", version: "1.1.0" });
  store.dispose();
});

test("automatic checks use the same single flight and quietly return to current when unchanged", () => {
  const checking = reduceUpdate(
    { kind: "current" },
    { type: "automaticCheckRequested", version: "1.1.0" },
  );
  expect(
    reduceUpdate(checking, {
      type: "automaticCheckRequested",
      version: "1.1.0",
    }),
  ).toBe(checking);
  expect(reduceUpdate(checking, { type: "probeCurrent" })).toEqual({
    kind: "current",
  });
});

test("loss classification, deadline and the service-updated dialog have one reducer owner", () => {
  const requested = reduceUpdate(installed, {
    type: "lossCheckRequested",
    now: 1_000,
  });
  expect(requested.loss).toEqual({
    kind: "checking",
    since: 1_000,
    deadline: 31_000,
  });
  expect(
    reduceUpdate(requested, { type: "lossCheckRequested", now: 2_000 }),
  ).toBe(requested);
  const replacing = reduceUpdate(requested, {
    type: "observationLost",
    now: 2_000,
    installedBuildChanged: true,
    version: "1.1.0",
  });
  const deferred = reduceUpdate(replacing, {
    type: "serviceUpdated",
    message: "Service uses a newer protocol",
  });
  expect(deferred.kind).toBe("externalReplace");
  expect(reduceUpdate(deferred, { type: "clock", now: 30_999 })).toBe(deferred);
  const dialog = reduceUpdate(deferred, { type: "clock", now: 31_000 });
  expect(dialog).toEqual({
    kind: "serviceUpdated",
    message: "Service uses a newer protocol",
  });
  expect(reduceUpdate(dialog, { type: "observationLive" })).toBe(dialog);
  expect(reduceUpdate(replacing, { type: "observationLive" })).toEqual(
    installed,
  );
});
test("Cancel suppresses automatic retries until an explicit restart", () => {
  const waiting = reduceUpdate(checking, { type: "probeBusy" });
  const cancelled = reduceUpdate(waiting, { type: "cancel" });
  expect(
    reduceUpdate(cancelled, {
      type: "automaticCheckRequested",
      version: "1.1.0",
    }),
  ).toBe(cancelled);
  expect(
    reduceUpdate(cancelled, { type: "restartRequested", idle: true }),
  ).toEqual(checking);
});
test("the lifecycle store owns expiry scheduling and retires it when observations recover", () => {
  let now = 100;
  let scheduled: { callback: () => void; delay: number } | undefined;
  let cancelled = 0;
  const store = createUpdateLifecycle(() => true, {
    now: () => now,
    schedule: (callback, delay) => {
      scheduled = { callback, delay };
      return () => {
        cancelled++;
      };
    },
  });
  store.send({ type: "lossCheckRequested", now });
  store.send({
    type: "observationLost",
    installedBuildChanged: true,
    now,
    version: "1.1.0",
  });
  expect(scheduled?.delay).toBe(30_000);
  store.send({ type: "serviceUpdated", message: "New protocol" });
  now = 30_100;
  scheduled?.callback();
  expect(store.read()).toEqual({
    kind: "serviceUpdated",
    message: "New protocol",
  });
  store.dispose();
  expect(cancelled).toBeGreaterThan(0);
});

test("loss classification cannot reopen or invalidate the in-flight probe", () => {
  const running = reduceUpdate(checking, { type: "probeStarted" });
  expect(running.kind).toBe("checking");
  if (running.kind !== "checking") throw new Error("Expected checking");
  const loss = reduceUpdate(running, { type: "lossCheckRequested", now: 100 });
  expect(loss.kind).toBe("checking");
  if (loss.kind !== "checking") throw new Error("Expected checking");
  expect(loss.probe).toBe(running.probe);
  expect(reduceUpdate(loss, { type: "probeStarted" })).toBe(loss);
});

test("Cancel survives later install notices and compatible service recovery until an explicit restart", () => {
  const cancelled = reduceUpdate(
    reduceUpdate(checking, { type: "probeBusy" }),
    { type: "cancel" },
  );
  const installedLater = reduceUpdate(cancelled, {
    type: "noticeInstalled",
    version: "1.2.0",
  });
  expect(installedLater).toEqual({ kind: "cancelled", version: "1.2.0" });
  const lost = reduceUpdate(installedLater, {
    type: "observationLost",
    installedBuildChanged: true,
    now: 100,
    version: "1.2.0",
  });
  const recovered = reduceUpdate(lost, { type: "observationLive" });
  expect(recovered).toEqual(installedLater);
  expect(
    reduceUpdate(recovered, {
      type: "automaticCheckRequested",
      version: "1.2.0",
    }),
  ).toBe(recovered);
  expect(
    reduceUpdate(recovered, { type: "restartRequested", idle: true }).kind,
  ).toBe("checking");
});
