import { test, expect } from "bun:test";
import { act } from "react";
import { createAppSurfaceCommandHost } from "@fungi.computer/nacre/command-host";
import { captureFrame } from "./frame-capture.js";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { TuiFrame } from "../src/frame.js";
import { createTuiFixture } from "./fixture.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { waitForFrame } from "./native-readiness.js";

for (const width of [80, 120])
  test(`first use points to the local Apps tryout (${String(width)})`, async () => {
    const fixture = createTuiFixture();
    const commands = createWhistle();
    const client = createQueryClient();
    const setup = await testRender(
      <QueryClientProvider client={client}>
        <TuiFrame session={fixture.session} commands={commands} />
      </QueryClientProvider>,
      { width, height: 24 },
    );
    try {
      await waitForFrame(setup, (frame) =>
        frame.includes("Start a conversation"),
      );
      expect(setup.captureCharFrame()).toContain(
        "Try local Apps: fungi oyster try",
      );
    } finally {
      await destroyTestRenderer(setup);
      commands.close();
      client.clear();
    }
  });

test("/apps names the sign-in step when no App directory is available", async () => {
  const fixture = createTuiFixture();
  const commands = createWhistle();
  const client = createQueryClient();
  const setup = await testRender(
    <QueryClientProvider client={client}>
      <TuiFrame session={fixture.session} commands={commands} />
    </QueryClientProvider>,
    { width: 120, height: 40 },
  );
  try {
    await waitForFrame(setup, (frame) => frame.includes("Ask anything"));
    const row = commands.snapshot().slash.find((row) => row.alias === "apps");
    expect(row).toBeDefined();
    if (row === undefined) throw new Error("/apps missing");
    await commands.execute(row.command, { origin: "programmatic" });
    await waitForFrame(setup, (frame) =>
      frame.includes("Sign in to Fungi with /login"),
    );
    expect(setup.captureCharFrame()).not.toContain("Unsupported command");
  } finally {
    await destroyTestRenderer(setup);
    commands.close();
    client.clear();
  }
});

for (const width of [80, 120])
  test(`help keeps the local Apps command visible at ${String(width)} columns`, async () => {
    const fixture = createTuiFixture();
    const commands = createWhistle();
    const host = createAppSurfaceCommandHost(commands);
    const client = createQueryClient();
    const setup = await testRender(
      <QueryClientProvider client={client}>
        <TuiFrame
          session={fixture.session}
          commands={commands}
          commandHost={host}
        />
      </QueryClientProvider>,
      { width, height: 24 },
    );
    try {
      await waitForFrame(setup, (frame) => frame.includes("Ask anything"));
      await act(async () => {
        await setup.mockInput.typeText("/help");
        setup.mockInput.pressEnter();
      });
      const frame = await waitForFrame(setup, (value) =>
        value.includes("Help"),
      );
      await captureFrame(
        setup,
        process.env.TUI_FTUX_CAPTURE_DIR,
        `help-visible-${String(width)}`,
      );
      expect(frame).toContain("Try local Apps: fungi oyster try.");
    } finally {
      await destroyTestRenderer(setup);
      host.dispose();
      commands.close();
      client.clear();
    }
  });
