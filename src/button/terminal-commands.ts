import type { WhistleRuntime } from "@fungi.computer/whistle";
import { createContext } from "react";

/** Shared by terminal surfaces mounted outside the pane shell. */
export const TerminalCommands = createContext<WhistleRuntime | undefined>(
  undefined,
);
