import { test, expect } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createAppSurfaceCommandHost } from "@fungi.computer/nacre/command-host";
import { createWhistle } from "@fungi.computer/whistle";
import { TuiFrame } from "../src/frame.js";
import { builtinPrograms } from "../src/builtin-programs.js";
import { programPanes } from "../src/panes/terminal/index.js";
import { captureFrame } from "./frame-capture.js";
import { createTuiFixture } from "./fixture.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { waitForFrame } from "./native-readiness.js";

for (const alias of ["doctor", "status", "board"])
  test(`/${alias} opens its admitted program in an owned pane`, async () => {
    const fixture = createTuiFixture();
    const commands = createWhistle();
    const host = createAppSurfaceCommandHost(commands);
    const client = createQueryClient();
    // Keep the fixture process alive until pane disposal so the test observes
    // dispatch and owned-PTY cleanup, using the production command declarations.
    const programs = builtinPrograms({
      command: [
        process.execPath,
        "--config=/dev/null",
        "--no-env-file",
        "-e",
        "console.log('CLI ' + process.argv.at(-1) + ' ready'); setInterval(() => {}, 1000)",
        "--",
      ],
      cwd: process.cwd(),
      env: {},
    });
    const setup = await testRender(
      <QueryClientProvider client={client}>
        <TuiFrame
          session={fixture.session}
          commands={commands}
          commandHost={host}
          paneKinds={programPanes(programs)}
        />
      </QueryClientProvider>,
      { width: 120, height: 40 },
    );
    try {
      await waitForFrame(setup, (frame) => frame.includes("Ask anything"));
      const row = commands.snapshot().slash.find((row) => row.alias === alias);
      expect(row).toBeDefined();
      if (row === undefined) throw new Error(`/${alias} missing`);
      await act(async () => {
        await host.execute(row.command, { origin: "programmatic" });
      });
      await waitForFrame(setup, (frame) =>
        frame.includes(`CLI ${alias} ready`),
      );
      await captureFrame(
        setup,
        process.env.TUI_FTUX_CAPTURE_DIR,
        `builtin-${alias}-120x40`,
      );
      expect(setup.captureCharFrame()).not.toContain("Unsupported command");
    } finally {
      await destroyTestRenderer(setup);
      host.dispose();
      client.clear();
    }
  });
