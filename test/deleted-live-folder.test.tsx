import { rmSync } from "node:fs";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { openPrivateLocalRuntimeHost } from "@fungi.computer/truffle";
import { contributeTerminalExitCommands } from "../src/button/terminal-exit.js";
import { TuiFrame } from "../src/frame.js";
import { waitForFrame, pressDecodedKey } from "./native-readiness.js";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";

for (const phase of ["before-send", "during-read", "during-exec"] as const)
  test(`deleting a live conversation folder ${phase} shows one recovery notice and leaves quit usable`, async () => {
    const parent = await mkdtemp(
      fileURLToPath(
        new URL("../../../.botanical/live-folder-", import.meta.url),
      ),
    );
    const folder = join(parent, "cwd");
    await mkdir(folder);
    const models = createModels();
    const faux = fauxProvider({
      provider: "faux-folder",
      models: [{ id: "folder", name: "Folder" }],
    });
    models.setProvider(faux.provider);
    const auth = spyOn(models, "checkAuth").mockResolvedValue({
      type: "api_key",
      source: "fixture",
    });
    faux.setResponses([
      () => {
        rmSync(folder, { recursive: true });
        return fauxAssistantMessage(
          phase === "during-exec"
            ? fauxToolCall("execute", {
                code: 'return await env.computers.local.exec({command:"pwd"});',
              })
            : fauxToolCall("read", { path: "missing" }),
          { stopReason: "toolUse" },
        );
      },
      ...(phase === "during-read"
        ? [
            fauxAssistantMessage(fauxToolCall("list", { path: "." }), {
              stopReason: "toolUse",
            }),
          ]
        : []),
      fauxAssistantMessage("Stopped because the folder is gone."),
    ]);
    const host = await openPrivateLocalRuntimeHost(
      {
        invocationRoot: parent,
        folder: "cwd",
        providerId: faux.getModel().provider,
        modelId: faux.getModel().id,
      },
      models,
    );
    const query = createQueryClient();
    const commands = createWhistle();
    let exited = false;
    const exitLease = contributeTerminalExitCommands(commands, {
      exit: () => {
        exited = true;
      },
      ctrlC: () => {
        exited = true;
        return Promise.resolve();
      },
    });
    const setup = await testRender(
      <QueryClientProvider client={query}>
        <TuiFrame
          session={host.session}
          commands={commands}
          onExit={() => {
            exited = true;
          }}
        />
      </QueryClientProvider>,
      { width: 200, height: 32 },
    );
    try {
      await waitForFrame(setup, (value) => value.includes("Ask anything"));
      if (phase === "before-send") await rm(folder, { recursive: true });
      await act(async () => {
        await setup.mockInput.typeText("continue");
        setup.mockInput.pressEnter();
      });
      const notice = `This conversation's folder was deleted: ${folder}. Your conversation is saved; open fungi in an existing folder to continue.`;
      await waitForFrame(
        setup,
        async (value) =>
          value.includes("folder was deleted") && (await host.idle()).idle,
        5_000,
      );
      await pressDecodedKey(setup, () => {
        setup.mockInput.pressEscape();
      });
      const frame = await waitForFrame(
        setup,
        (value) =>
          !value.includes("Not sent:") && value.includes("folder was deleted"),
      );
      const text = frame
        .split("\n")
        .map((line) => line.trim())
        .join(" ")
        .replace(/\s+/gu, " ");
      expect(text).toContain(notice);
      expect(text).not.toContain("(ref ");
      expect(
        text.split("This conversation's folder was deleted:"),
        frame,
      ).toHaveLength(2);
      expect(setup.renderer.isDestroyed).toBe(false);
      if (phase === "before-send")
        expect(await host.session.read()).toMatchObject({
          messages: [],
        });
      else
        expect(
          (await host.session.read()).messages.some(
            ({ value }) => value.role === "toolResult" && value.isError,
          ),
        ).toBe(true);
      await act(async () => {
        setup.mockInput.pressKey("a", { ctrl: true });
        setup.mockInput.pressKey("k", { ctrl: true });
        await setup.mockInput.typeText("/exit");
        setup.mockInput.pressEnter();
      });
      await waitForFrame(setup, () => exited);
      expect(exited).toBe(true);
    } finally {
      await destroyTestRenderer(setup);
      exitLease.dispose();
      commands.close();
      query.clear();
      await host.close();
      auth.mockRestore();
      await rm(parent, { recursive: true, force: true });
    }
  }, 10_000);
