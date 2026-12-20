import { useEffect, useSyncExternalStore } from "react";
import { useToast, type ToastInput } from "./button/index.js";
import { watchFungiUpdates, runningVersion } from "./update-notifications.js";
import type {
  UpdateLifecycle,
  UpdateLifecycleStore,
} from "./update-lifecycle.js";

const updateKey = "installed-update";
export function updateToast(
  state: UpdateLifecycle,
  lifecycle: UpdateLifecycleStore,
): ToastInput | undefined {
  const base = {
    variant: "info",
    key: updateKey,
    duration: "until-dismissed",
  } as const;
  switch (state.kind) {
    case "serviceReady":
    case "serviceUpdated":
    case "current":
      return undefined;
    case "available":
      return {
        variant: "info",
        key: updateKey,
        message: `Fungi ${state.version} is available: run fungi update`,
      };
    case "cancelled":
    case "installed":
      return {
        ...base,
        message: "Update installed: restart to update",
        action: { label: "Restart to update", run: lifecycle.request },
      };
    case "waitingForIdle":
      return {
        ...base,
        message: "Fungi is updating… Waiting for running turns to finish",
        action: {
          label: "Cancel",
          run: () => {
            lifecycle.send({ type: "cancel" });
          },
        },
      };
    case "checking":
      if (state.afterBusy)
        return {
          ...base,
          message: "Fungi is updating… Waiting for running turns to finish",
          action: {
            label: "Cancel",
            run: () => {
              lifecycle.send({ type: "cancel" });
            },
          },
        };
      return state.mode === "automatic"
        ? undefined
        : { ...base, message: "Restarting to update…" };
    case "handingOff":
      return { ...base, message: "Restarting to update…" };
    case "externalReplace":
      return { ...base, message: "Fungi is updating…" };
    case "failed":
      return {
        ...base,
        variant: "warning",
        message: state.cause.startsWith("Restart cancelled:")
          ? state.cause
          : `Restart to update failed: ${state.cause}`,
        action: { label: "Retry", run: lifecycle.request },
      };
  }
}

/** The application machine owns updates; the shared toast provider owns presentation. */
export function UpdateToasts({
  lifecycle,
  watch = watchFungiUpdates,
}: Readonly<{
  lifecycle: UpdateLifecycleStore;
  watch?: typeof watchFungiUpdates;
}>) {
  const toast = useToast();
  const state = useSyncExternalStore(lifecycle.subscribe, lifecycle.read);
  useEffect(
    () =>
      watch((notice) => {
        lifecycle.send({
          type:
            notice.kind === "available" ? "noticeAvailable" : "noticeInstalled",
          version: notice.version,
        });
      }),
    [lifecycle, watch],
  );
  useEffect(() => {
    toast.dismissKey(updateKey);
    const input = updateToast(state, lifecycle);
    if (input !== undefined) toast.show(input);
  }, [toast, state, lifecycle]);
  useEffect(() => {
    if (process.env.FUNGI_UPDATED_FROM !== undefined) {
      delete process.env.FUNGI_UPDATED_FROM;
      toast.show({
        variant: "success",
        message: `Updated to ${runningVersion}`,
      });
    }
  }, [toast]);
  return null;
}
