import assert from "node:assert/strict";
import process from "node:process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "bun:test";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";
import { session, keys } from "./interactive-terminal.mjs";

for (const theme of ["dark", "light"])
  for (const entry of ["first", "login", "acp"])
    for (const outcome of ["refusal", "success"])
      test(`${entry} ${outcome} keeps the appropriate next step open (${theme})`, async () => {
        const isolated = await createIsolatedCliEnvironment();
        const capture = process.env.TUI_FTUX_CAPTURE_DIR;
        const directory = capture ?? join(isolated.home, "shots");
        const name = `${process.env.TUI_FTUX_PHASE ?? "test"}-${entry}-${outcome}-${theme}-120x40`;
        await mkdir(directory, { recursive: true });
        const terminal = session({
          command: [
            "setsid",
            "-c",
            process.execPath,
            "--config=/dev/null",
            "--no-env-file",
            join(import.meta.dir, "fixtures/first-launch-login.ts"),
            outcome,
            entry,
          ],
          cwd: isolated.home,
          env: isolated.env,
          cols: 120,
          rows: 40,
          theme,
          outDir: directory,
        });
        try {
          assert.ok(
            await terminal.waitFor((text) =>
              text.includes("How should fungi reach a model?"),
            ),
            "sign-in door appears",
          );
          await terminal.type(keys.down);
          await terminal.type(keys.enter);
          if (outcome === "refusal") {
            assert.ok(
              await terminal.waitFor(
                (text) =>
                  text.includes("doesn't accept sign-in with a code") &&
                  text.includes("How should fungi reach a model?"),
              ),
              "the refusal has a plain-language cause above the same door",
            );
            await terminal.flush();
            if (capture && entry !== "acp") await terminal.shot(name);
            assert.equal(
              terminal.exited(),
              false,
              "a refused sign-in must not exit the CLI",
            );
            assert.ok(
              terminal.text().includes("doesn't accept sign-in with a code"),
              "405 has a plain-language cause",
            );
            assert.equal(
              terminal.text().split("doesn't accept sign-in with a code")
                .length - 1,
              1,
              "show the cause once",
            );
            assert.ok(
              terminal.text().includes("How should fungi reach a model?"),
              "return to the door",
            );
            assert.ok(
              terminal.text().includes("Use an API key"),
              "keep other choices available",
            );
            // Drive another real door to prove the prompt accepts input again.
            await terminal.type(keys.down);
            await terminal.type(keys.down);
            await terminal.type(keys.enter);
            assert.ok(
              await terminal.waitFor((text) =>
                text.includes("Which provider's API key?"),
              ),
              "another sign-in method works",
            );
            await terminal.type(keys.enter);
            assert.ok(
              await terminal.waitFor((text) =>
                text.includes("Enter OpenAI API key"),
              ),
              "the first provider opens its key field",
            );
            await terminal.type(keys.escape);
            assert.ok(
              await terminal.waitFor(
                (text) => text.includes("More providers"),
                5000,
              ),
              "Escape from the key field returns to the provider list",
            );
            await terminal.type(keys.down);
            await terminal.type(keys.enter);
            assert.ok(
              await terminal.waitFor((text) =>
                text.includes("Enter Anthropic API key"),
              ),
              "the user can switch providers without restarting sign-in",
            );
            await terminal.type(keys.ctrlc);
            assert.ok(
              await terminal.waitFor(() => terminal.exited()),
              "cancellation finishes",
            );
          } else if (entry === "acp") {
            assert.ok(
              await terminal.waitFor(() => terminal.exited()),
              "editor sign-in returns to the editor",
            );
            assert.equal(terminal.child.exitCode, 0);
            assert.ok(terminal.text().includes("Fungi login complete."));
            assert.ok(!terminal.text().includes("Ask anything"));
          } else {
            // Sign-in then starts the whole chat, which on a loaded runner takes
            // longer than one screen change.
            await terminal.waitFor(
              (text) => text.includes("Ask anything"),
              30_000,
            );
            await terminal.flush();
            if (capture && entry !== "acp") await terminal.shot(name);
            assert.equal(
              terminal.exited(),
              false,
              "successful sign-in must keep the chat open",
            );
            assert.ok(
              terminal.text().includes("Ask anything"),
              "continue directly into chat",
            );
            if (entry === "first") {
              const setup = JSON.parse(
                await readFile(
                  join(isolated.home, ".fungi/onboarding.json"),
                  "utf8",
                ),
              );
              assert.equal(setup.door, "hosted");
            }
            await terminal.type(keys.ctrlc);
            if (!(await terminal.waitFor(() => terminal.exited(), 1_000)))
              await terminal.type(keys.ctrlc);
            assert.ok(
              await terminal.waitFor(() => terminal.exited()),
              "chat cleanup exits on Ctrl-C",
            );
          }
        } finally {
          await terminal.kill();
          await isolated.cleanup();
        }
      });
