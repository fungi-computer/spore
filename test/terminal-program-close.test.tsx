import { expect, test } from "bun:test";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { testPaneRender } from "./pane-render.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";
import { TerminationPrompt } from "../src/panes/terminal/termination-prompt.js";

for (const programName of ["Board", undefined]) {
  test(`termination names ${programName ?? "the local shell"}`, async () => {
    function Prompt() {
      const { colors } = useTerminalTheme("mocha");
      return (
        <TerminationPrompt
          quitting={false}
          programName={programName}
          colors={colors}
          choices={[{ name: "Keep open" }, { name: "Close" }]}
          onCancel={() => undefined}
          onSelect={() => undefined}
        />
      );
    }
    const setup = await testPaneRender(<Prompt />, { width: 80, height: 24 });
    try {
      await setup.renderOnce();
      const text = setup.captureCharFrame();
      expect(text).toContain(
        programName === undefined
          ? "Close local shell and terminate its jobs?"
          : "Close Board?",
      );
      if (programName !== undefined) expect(text).not.toContain("shell");
    } finally {
      await destroyTestRenderer(setup);
    }
  });
}
