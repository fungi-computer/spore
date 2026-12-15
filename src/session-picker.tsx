import { useTerminalDimensions } from "@opentui/react";
import { fitFooterCaption } from "./button/footer-layout.js";
import { sessionChoiceDisplay } from "./session-choice-display.js";
import { ModalHeader, modalContentWidth } from "./button/modal.js";
import { Picker } from "./button/picker.js";
import { DialogSurface, useHostColors } from "./button/dialog-surface.js";
import type { PrivateLocalSessionChoice } from "@fungi.computer/truffle/service";
import { useTerminalTheme } from "./button/terminal-theme.js";
import type { ThemeName } from "./button/theme-preferences.js";

export type SessionPickerProps = Readonly<{
  sessions: readonly PrivateLocalSessionChoice[];
  onCancel: () => void;
  onSelect: (index: number) => void;
  initialTheme?: ThemeName | undefined;
  themeError?: string | undefined;
}>;

/** Standalone picker composer; the application uses its existing DialogHost. */
export function SessionPicker(props: SessionPickerProps) {
  const { colors } = useTerminalTheme(props.initialTheme ?? "terminal");
  return (
    <DialogSurface colors={colors} onClose={props.onCancel}>
      <SessionPickerContent {...props} />
    </DialogSurface>
  );
}

export function SessionPickerContent({
  sessions,
  onCancel,
  onSelect,
  themeError,
}: SessionPickerProps) {
  const colors = useHostColors();
  const dimensions = useTerminalDimensions();
  const compact = dimensions.height < 14;
  const width = modalContentWidth(dimensions.width);
  const labels = sessions.map((session) => sessionChoiceDisplay(session));
  // Reserve title space when the dialog is narrower than its activity column.
  const activityWidth = Math.max(
    1,
    Math.min(
      width - 28,
      Math.max(...labels.map((label) => Bun.stringWidth(label.when)), 1),
    ),
  );
  return (
    <box flexDirection="column" rowGap={compact ? 0 : 1}>
      <ModalHeader
        content={{
          title: "Resume a conversation",
          summary: themeError ?? "Pick one to continue where you left off.",
        }}
        width={width}
        compact={compact}
        colors={colors}
      />
      <Picker
        searchable
        descriptionWrap={false}
        descriptionWidth={activityWidth}
        colors={colors}
        choices={labels.map((label) => ({
          name: label.title,
          description: fitFooterCaption(label.when, activityWidth),
        }))}
        onCancel={onCancel}
        onSelect={onSelect}
      />
    </box>
  );
}
