import { useActiveKeys, usePendingSequence } from "@opentui/keymap/react";
import {
  createContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import type { AppSurfaceCommandHost } from "@fungi.computer/nacre/command-host";
import { useTerminalDimensions } from "@opentui/react";
import { fitHints } from "../button/hint-row.js";
import { useHostColors } from "../button/dialog-surface.js";
import { displayText } from "./display-text.js";

/** The native application supplies hints; a keymap-disabled workspace has none. */
export const KeyHintsContext = createContext<ReactNode>(null);

/** A nonmodal view of the maintained keymap's pending continuations. */
export function WhichKeyStrip({
  host,
}: Readonly<{ host: AppSurfaceCommandHost }>) {
  const { width } = useTerminalDimensions();
  const pending = usePendingSequence();
  const keys = useActiveKeys();
  const snapshot = useSyncExternalStore(host.subscribe, host.active);
  const colors = useHostColors();
  const [visible, setVisible] = useState(false);
  const armed = pending.length > 0;
  useEffect(() => {
    if (!armed) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => {
      setVisible(true);
    }, 200);
    return () => {
      clearTimeout(timer);
    };
  }, [armed]);
  if (!armed || !visible) return null;
  const rows = keys.map((key) => {
    const command = snapshot.bindings.find(
      (row) => row.commandId === key.command,
    );
    return {
      key: key.display.replaceAll("<leader>", "Ctrl K"),
      title: command?.title ?? (key.continues ? "…" : ""),
    };
  });
  const unique = [...new Map(rows.map((row) => [row.title, row])).values()];
  const hints = fitHints(
    unique.map((row, index) => ({
      keys: row.key,
      label: displayText(row.title),
      priority: row.title === "All commands" ? 0 : index + 1,
    })),
    width - 2,
  );
  return (
    <box
      position="absolute"
      bottom={0}
      left={1}
      right={1}
      height={1}
      backgroundColor={colors.background}
      zIndex={50}
    >
      <text fg={colors.foreground} wrapMode="none">
        {hints.map((hint, index) => (
          <span key={hint.keys}>
            <span fg={colors.accent} attributes={1}>
              {hint.keys}
            </span>
            {` ${hint.label}${index === hints.length - 1 ? "" : " · "}`}
          </span>
        ))}
      </text>
    </box>
  );
}
