import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "bun:test";
import { createWhistle } from "@fungi.computer/whistle";
import { runFungiCli } from "../src/cli.js";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";
import { createTuiFixture } from "./fixture.js";
import { noOpClientExtensions } from "./client-extension-fixture.mjs";

for (const mode of [
  "startup-close",
  "picker-cancel",
  "saved-session",
  "other-folder",
  "resume-options",
  "empty-session",
  "closed-terminal",
  "failed-output",
])
  test(`exit guidance follows actual Session selection: ${mode}`, async () => {
    const isolated = await createIsolatedCliEnvironment();
    const elsewhere = join(isolated.home, "my project");
    await mkdir(elsewhere);
    const fixture = createTuiFixture();
    let output = "";
    let opened = 0;
    let picker = false;
    const host = {
      agentId: "agent-fixture",
      sessionId: "session-fixture",
      databasePath: "/fixture/agent.sqlite",
      session: fixture.session,
      sandboxStatus: async () => ({ mode: "full-access", available: true }),
      close: async () => undefined,
    };
    let selection;
    const open = async (input) => {
      opened++;
      selection = input;
      return host;
    };
    try {
      const completion = runFungiCli(
        mode === "picker-cancel"
          ? ["resume"]
          : mode === "other-folder"
            ? ["new", "-C", elsewhere]
            : mode === "resume-options"
              ? [
                  "resume",
                  "session-fixture",
                  "--read-only",
                  "--fungi-mcp",
                  "https://hub.test/api/teams/selected/mcp",
                ]
              : ["new"],
        {
          cwd: isolated.home,
          interactive: true,
          stdout: {
            isTTY: mode === "closed-terminal",
            write: (chunk) => {
              if (mode === "closed-terminal" || mode === "failed-output")
                throw Object.assign(new Error("synthetic output failure"), {
                  code: "EIO",
                });
              output += String(chunk);
              return true;
            },
          },
        },
        {
          createServiceManager: () => ({
            status: async () => undefined,
            folderTeams: async () => [],
            models: async () => ({ models: [], failures: [] }),
            discover: async () => ({
              agents: [
                {
                  agentId: "agent-fixture",
                  databasePath: host.databasePath,
                  sessionCount: 2,
                },
              ],
              sessions: ["session-fixture", "older"].map((sessionId) => ({
                databasePath: host.databasePath,
                sessionId,
                title: sessionId,
                hasContent: mode !== "empty-session" || sessionId === "older",
                createdAt: 1,
                updatedAt: 2,
                resume: open,
              })),
              problems: [],
            }),
            connect: open,
            createSession: open,
          }),
          loadThemePreference: async () => ({
            theme: "terminal",
            sigils: "off",
          }),
          prepareClientExtensions: noOpClientExtensions,
          createWhistle,
          createQueryClient: () => ({ clear: () => undefined }),
          createRenderer: async (options) => {
            if (mode === "startup-close") options.onDestroy();
            return {
              isDestroyed: mode === "startup-close",
              destroy() {
                this.isDestroyed = true;
                options.onDestroy();
              },
            };
          },
          createRoot: () => ({
            render: () => undefined,
            unmount: () => undefined,
          }),
          enableKeymap: false,
          renderConnecting: () => undefined,
          renderPicker: (_root, _sessions, _select, cancel) => {
            picker = true;
            cancel();
          },
          render: (_root, _query, _session, _commands, exit) => {
            exit();
          },
        },
        isolated.home,
      );
      if (mode === "failed-output") {
        await assert.rejects(completion, { code: "EIO" });
        assert.equal(opened, 1);
        return;
      }
      await completion;
      if (mode === "saved-session") {
        assert.equal(opened, 1);
        assert.equal(
          output.split("Reopen with fungi resume session-fixture").length,
          2,
        );
      } else if (mode === "resume-options") {
        assert.equal(selection.mode, "read-only");
        // Saved for the service to read before the Session opened.
        assert.match(
          await readFile(
            join(isolated.home, ".fungi", "team-mcp.json"),
            "utf8",
          ),
          /api\/teams\/selected\/mcp/u,
        );
      } else if (mode === "other-folder") {
        assert.ok(
          output.includes(
            `Reopen with fungi resume session-fixture -C '${elsewhere}'`,
          ),
          output,
        );
      } else {
        assert.equal(
          opened,
          ["closed-terminal", "empty-session"].includes(mode) ? 1 : 0,
        );
        if (mode === "picker-cancel") assert.equal(picker, true);
        assert.doesNotMatch(output, /Reopen with fungi resume/u);
      }
    } finally {
      await isolated.cleanup();
    }
  });
