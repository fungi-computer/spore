import { expect, test } from "bun:test";
import { act, useEffect, useState } from "react";
import { testRender } from "@opentui/react/test-utils";
import { captureFrame } from "./frame-capture.js";
import { Landing } from "../src/landing.js";
import { ToastProvider, useToast } from "../src/button/toast.js";
import { HostColorsContext } from "../src/button/dialog-surface.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";
import { waitForFrame, pressDecodedKey } from "./native-readiness.js";

const cause = "OpenAI rejected this API key (HTTP 401).";
function OtherNotification() {
  const toast = useToast();
  useEffect(() => {
    toast.show({
      key: "other-work",
      variant: "info",
      message: "Background work",
      duration: "until-dismissed",
    });
  }, [toast]);
  return null;
}
function Flow({
  theme,
  other = false,
}: {
  theme: "mocha" | "latte";
  other?: boolean;
}) {
  const { colors } = useTerminalTheme(theme);
  const [opened, open] = useState(false);
  return (
    <HostColorsContext.Provider value={colors}>
      <ToastProvider>
        {other ? <OtherNotification /> : null}
        {opened ? (
          <text>Conversation ready</text>
        ) : (
          <Landing
            sessions={[]}
            folder="/project"
            loadSummary={() =>
              Promise.resolve({
                account: undefined,
                model: undefined,
                issue: cause,
              })
            }
            choose={() => {
              open(true);
            }}
          />
        )}
      </ToastProvider>
    </HostColorsContext.Provider>
  );
}
for (const theme of ["mocha", "latte"] as const)
  for (const width of [80, 120]) {
    test(`landing keeps its header readable and clears its toast on open (${theme}, ${String(width)})`, async () => {
      const setup = await testRender(<Flow theme={theme} />, {
        width,
        height: 24,
      });
      try {
        const frame = await waitForFrame(setup, (value) =>
          value.includes("HTTP 401"),
        );
        await captureFrame(
          setup,
          process.env.TUI_FTUX_CAPTURE_DIR,
          `landing-before-${theme}-${String(width)}`,
        );
        expect(frame).toContain("fungi · Your ideas, growing.");
        expect(frame).toContain("/login");
        expect(frame).not.toContain("Run fungi login");
        await pressDecodedKey(setup, () => {
          setup.mockInput.pressEnter();
        });
        const opened = await waitForFrame(setup, (value) =>
          value.includes("Conversation ready"),
        );
        await captureFrame(
          setup,
          process.env.TUI_FTUX_CAPTURE_DIR,
          `landing-opened-${theme}-${String(width)}`,
        );
        expect(opened).not.toContain("HTTP 401");
      } finally {
        act(() => {
          setup.renderer.destroy();
        });
      }
    });
  }
test("opening a conversation removes queued landing attention but keeps another owner's notification", async () => {
  const setup = await testRender(<Flow theme="mocha" other />, {
    width: 120,
    height: 40,
  });
  try {
    await waitForFrame(setup, (frame) => frame.includes("+1 more"));
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEnter();
    });
    const opened = await waitForFrame(setup, (frame) =>
      frame.includes("Conversation ready"),
    );
    expect(opened).toContain("Background work");
    expect(opened).not.toContain("+1 more");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});
