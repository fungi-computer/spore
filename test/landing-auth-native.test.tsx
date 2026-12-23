import { expect, test } from "bun:test";
import { act, useState } from "react";
import { testRender } from "@opentui/react/test-utils";
import {
  Landing,
  type LandingProps,
  type LandingChoice,
} from "../src/landing.js";
import { HostColorsContext } from "../src/button/dialog-surface.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";
import type { ThemeName } from "../src/button/theme-preferences.js";
import { ToastProvider } from "../src/button/toast.js";
import { pressDecodedKey, waitForFrame } from "./native-readiness.js";
function ThemedLanding({
  theme,
  ...props
}: LandingProps & { theme: ThemeName }) {
  const presentation = useTerminalTheme(theme);
  return (
    <HostColorsContext.Provider value={presentation.colors}>
      <ToastProvider>
        <Landing {...props} />
      </ToastProvider>
    </HostColorsContext.Provider>
  );
}

test("a refused saved key is one toast; dismissing it keeps the landing rows and selection", async () => {
  const picked: (LandingChoice | undefined)[] = [];
  const message = "OpenAI rejected this API key (HTTP 401).";
  const setup = await testRender(
    <ThemedLanding
      theme="mocha"
      sessions={[]}
      folder="/project"
      loadSummary={() =>
        Promise.resolve({
          account: undefined,
          model: undefined,
          issue: message,
        })
      }
      choose={(choice) => picked.push(choice)}
    />,
    { width: 120, height: 36, exitOnCtrlC: false },
  );
  try {
    const before = await waitForFrame(setup, (frame) =>
      frame.includes("rejected this API key"),
    );
    expect(before).toContain("Not signed in");
    expect(before).toContain("/login");
    expect(before).not.toContain("fungi login");
    expect(before.match(/rejected this API key/g)).toHaveLength(1);
    const signInRow = before
      .split("\n")
      .findIndex((line) => line.includes("Not signed in"));
    expect(signInRow).toBeGreaterThanOrEqual(0);
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEscape();
    });
    const after = await waitForFrame(
      setup,
      (frame) => !frame.includes("rejected this API key"),
    );
    expect(
      after.split("\n").findIndex((line) => line.includes("Not signed in")),
    ).toBe(signInRow);
    expect(after).toContain("+ New session");
    expect(picked).toEqual([]);
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});

test("opening a conversation removes the landing's auth toast immediately", async () => {
  const loadSummary = () =>
    Promise.resolve({
      account: undefined,
      model: undefined,
      issue: "OpenAI rejected this API key (HTTP 401).",
    });
  function Application() {
    const presentation = useTerminalTheme("mocha");
    const [landing, setLanding] = useState(true);
    return (
      <HostColorsContext.Provider value={presentation.colors}>
        <ToastProvider>
          {landing ? (
            <Landing
              sessions={[]}
              folder="/project"
              loadSummary={loadSummary}
              choose={() => {
                setLanding(false);
              }}
            />
          ) : (
            <text>Conversation opened</text>
          )}
        </ToastProvider>
      </HostColorsContext.Provider>
    );
  }
  const setup = await act(async () =>
    testRender(<Application />, { width: 120, height: 36, exitOnCtrlC: false }),
  );
  try {
    const before = await waitForFrame(setup, (frame) =>
      frame.includes("rejected this API key"),
    );
    expect(before).toContain("/login");
    expect(before).not.toContain("fungi login");
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEnter();
    });
    const after = await waitForFrame(setup, (frame) =>
      frame.includes("Conversation opened"),
    );
    expect(after).not.toContain("rejected this API key");
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
});
