import type { ComponentProps } from "react";
import { ModalPrompt, Picker, type PaneKit } from "../../button/index.js";

/** The shared modal header over the two safe-first termination choices. */
export function TerminationPrompt({
  quitting,
  programName,
  colors,
  choices,
  onCancel,
  onSelect,
}: Readonly<{
  quitting: boolean;
  programName?: string | undefined;
  colors: ReturnType<PaneKit["theme"]["read"]>["colors"];
  choices: ComponentProps<typeof Picker>["choices"];
  onCancel: () => void;
  onSelect: (index: number) => void;
}>) {
  return (
    <ModalPrompt
      content={{
        title:
          programName !== undefined
            ? quitting
              ? `Quit and stop ${programName}?`
              : `Close ${programName}?`
            : quitting
              ? "Quit and terminate running shell jobs?"
              : "Close local shell and terminate its jobs?",
        summary:
          programName === undefined
            ? "Jobs still running in the shell stop when it closes."
            : `${programName} will stop when its pane closes.`,
      }}
      colors={colors}
    >
      <Picker
        colors={colors}
        choices={choices}
        onCancel={onCancel}
        onSelect={onSelect}
      />
    </ModalPrompt>
  );
}
