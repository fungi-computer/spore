import { createContext, useContext, useSyncExternalStore } from "react";
import type { PaneValue } from "./index.js";

/** Read-only terminal update status, shared by every pane. */
export type TerminalUpdateStatus = "restarting" | "updating" | undefined;
export const TerminalUpdateContext = createContext<
  PaneValue<TerminalUpdateStatus> | undefined
>(undefined);
const noSubscription = () => () => undefined;
const noUpdate = () => undefined;

export function useTerminalUpdateStatus(): TerminalUpdateStatus {
  const source = useContext(TerminalUpdateContext);
  return useSyncExternalStore(
    source?.subscribe ?? noSubscription,
    source?.read ?? noUpdate,
  );
}
