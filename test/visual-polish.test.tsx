import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { Landing } from "../src/landing.js";
import { TuiFrame } from "../src/frame.js";
import { HostColorsContext } from "../src/button/dialog-surface.js";
import { useTerminalTheme } from "../src/button/terminal-theme.js";
import type { ThemeName } from "../src/button/theme-preferences.js";
import type { TuiSandboxSource } from "../src/button/local-sandbox.js";
import { ToastProvider } from "../src/button/toast.js";
import { createTuiFixture } from "./fixture.js";
import { waitForFrame } from "./native-readiness.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { captureFrame } from "./frame-capture.js";
import { executeAlias } from "./command-selection.js";

function SignedOut({ theme }: { theme: ThemeName }) {
  const presentation = useTerminalTheme(theme);
  return (
    <HostColorsContext.Provider value={presentation.colors}>
      <ToastProvider>
        <Landing
          folder="/project"
          sessions={[]}
          loadSummary={() =>
            Promise.resolve({ account: undefined, model: undefined })
          }
          choose={() => undefined}
        />
      </ToastProvider>
    </HostColorsContext.Provider>
  );
}
const cause = "OpenAI rejected the API key (HTTP 401).";
for (const theme of ["latte", "mocha"] as const)
  for (const { width, pixels, height } of [
    { width: 176, pixels: 1440, height: 48 },
    { width: 44, pixels: 390, height: 44 },
  ]) {
    const suffix = `${String(pixels)}-${theme === "latte" ? "light" : "dark"}`;
    test(`signed-out landing has one actionable sign-in line (${suffix})`, async () => {
      const setup = await testRender(<SignedOut theme={theme} />, {
        width,
        height,
        exitOnCtrlC: false,
      });
      try {
        const frame = await waitForFrame(setup, (value) =>
          value.includes("Not signed in"),
        );
        await captureFrame(
          setup,
          process.env.TUI_BATCH3_CAPTURE_DIR,
          `08-terminal-landing-${suffix}`,
        );
        expect(frame).not.toContain("Sign in to start:");
        expect(frame).toContain("/login");
        expect(frame.match(/Not signed in/gu)).toHaveLength(1);
      } finally {
        await destroyTestRenderer(setup);
      }
    });
    for (const state of ["permissions", "failed"] as const)
      test(`terminal ${state} keeps its reason readable once (${suffix})`, async () => {
        const fixture = createTuiFixture({
          messages:
            state === "failed"
              ? [
                  {
                    id: "failure-reply",
                    commandId: "failed-turn",
                    sequence: 1,
                    value: {
                      ...fauxAssistantMessage(cause),
                      stopReason: "error",
                      errorMessage: cause,
                    },
                  },
                ]
              : [],
        });
        const query = createQueryClient(),
          commands = createWhistle();
        const sandboxSource: TuiSandboxSource = {
          identity: "polish-proof",
          read: () => Promise.resolve({ mode: "workspace", available: true }),
          setMode: () => Promise.resolve(),
          rules: {
            list: () => Promise.resolve([]),
            remove: () => Promise.resolve([]),
          },
        };
        const setup = await testRender(
          <QueryClientProvider client={query}>
            <TuiFrame
              session={fixture.session}
              commands={commands}
              initialTheme={theme}
              sandboxSource={sandboxSource}
            />
          </QueryClientProvider>,
          { width, height, exitOnCtrlC: false },
        );
        try {
          if (state === "permissions") {
            await waitForFrame(setup, (frame) =>
              frame.includes("Ask anything"),
            );
            await act(async () => {
              expect(
                await executeAlias(commands, "permissions", {
                  origin: "slash",
                }),
              ).toEqual({ status: "handled" });
            });
            await waitForFrame(setup, (frame) =>
              frame.includes("Current mode:"),
            );
          } else await waitForFrame(setup, (frame) => frame.includes("OpenAI"));
          await act(async () => {
            await setup.renderOnce();
            await setup.renderOnce();
          });
          await captureFrame(
            setup,
            process.env.TUI_BATCH3_CAPTURE_DIR,
            `${state === "permissions" ? "09-terminal-permissions" : "10-terminal-failure"}-${suffix}`,
          );
          const frame = setup.captureCharFrame(),
            plain = frame.replace(/\s+/gu, " ");
          if (state === "permissions")
            expect(plain).toContain("Outside the sandbox, as you.");
          else {
            expect(frame).not.toContain("Reply failed");
            expect(plain.split(cause)).toHaveLength(2);
            expect(plain).toContain("/login");
          }
        } finally {
          await destroyTestRenderer(setup);
          commands.close();
          query.clear();
          await fixture.waitForClose();
        }
      });
  }

test("the sign-in action wraps intact in a 32-column terminal", async () => {
  const setup = await testRender(<SignedOut theme="mocha" />, {
    width: 32,
    height: 24,
    exitOnCtrlC: false,
  });
  try {
    const frame = await waitForFrame(setup, (value) =>
      value.includes("Not signed in"),
    );
    expect(frame.replace(/\s+/gu, " ")).toContain("Not signed in · /login");
    expect(frame).not.toContain("Sign in to start:");
  } finally {
    await destroyTestRenderer(setup);
  }
});
