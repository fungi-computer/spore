import { join } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { Terminal as Emulator } from "@xterm/headless";
import {
  createPrivateCredentialStore,
  resolveDefaultCredentialPath,
} from "@fungi.computer/truffle";
import { test, expect } from "bun:test";
import { PassThrough } from "node:stream";
import { Cli } from "@fungi.computer/lantern";
import { runFungiCli } from "../src/cli.js";
import { hasOnboarding } from "../src/onboarding.js";
import { childHangLimit } from "./child-hang-limit.js";

test("sign-in reuses the setup prompt owner and its back hint", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let displayed = "";
  let asked = false;
  output.on("data", (value: Buffer) => {
    const text = value.toString();
    displayed += text;
    if (!asked && text.includes("Enter fixture API key")) {
      asked = true;
      queueMicrotask(() => input.write("\u0003"));
    }
  });
  const cli = new Cli({
    brand: "fungi",
    interactive: true,
    input,
    output,
    cancelHint: "Esc to go back · Ctrl+C exits setup",
  });
  try {
    const failure = await runFungiCli(
      ["login", "--provider", "openai", "--auth-type", "api_key"],
      {
        stdin: input,
        stdout: output,
        interactive: true,
        cli,
      },
      {
        runAuth: async (_command, options) => {
          if (options?.interaction === undefined)
            throw new Error("Missing sign-in interaction");
          await options.interaction.prompt({
            type: "secret",
            message: "Enter fixture API key",
          });
        },
      },
    ).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(failure).toMatchObject({ name: "AbortError" });
    expect(displayed).toContain("Esc to go back");
    expect(displayed).toContain("Ctrl+C exits setup");
  } finally {
    input.destroy();
    output.destroy();
  }
});

for (const existing of [false, true])
  test(`first-run Ctrl-C keeps the real auth store untouched (${existing ? "existing" : "absent"})`, async () => {
    const { createIsolatedCliEnvironment } =
      await import("./cli-test-isolation.js");
    const isolated = await createIsolatedCliEnvironment();
    const credentialPath = resolveDefaultCredentialPath(isolated.home);
    if (existing)
      await createPrivateCredentialStore(credentialPath).modify(
        "fixture-unrelated",
        () => Promise.resolve({ type: "api_key", key: "synthetic-unused" }),
      );
    const before = existing ? await readFile(credentialPath) : undefined;
    const beforeStat = existing
      ? await stat(credentialPath, { bigint: true })
      : undefined;
    const terminal = new Emulator({
      cols: 120,
      rows: 40,
      convertEol: true,
      allowProposedApi: true,
    });
    const child = Bun.spawn(
      [
        process.execPath,
        "--config=/dev/null",
        "--no-env-file",
        join(import.meta.dir, "fixtures/onboarding-cli-interrupt.ts"),
      ],
      {
        cwd: isolated.home,
        env: isolated.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { promise: deadline, reject: rejectDeadline } =
      Promise.withResolvers<never>();
    const waitForPhase = (phase: string) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        rejectDeadline(
          new Error(`First-run CLI timed out: it did not ${phase}`),
        );
      }, childHangLimit);
    };
    waitForPhase("show the setup question");
    let door = false;
    let provider = false;
    let key = false;
    let output = "";
    const observe = (async () => {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        terminal.write(value);
        output += decoder.decode(value, { stream: true });
        if (!door && output.includes("How should fungi reach a model?")) {
          door = true;
          waitForPhase("show the provider question");
          await child.stdin.write("\u001b[B\u001b[B\r");
        }
        if (!provider && output.includes("Which provider's API key?")) {
          provider = true;
          waitForPhase("show the API key prompt");
          await child.stdin.write("\r");
        }
        if (!key && output.includes("Enter OpenAI API key")) {
          key = true;
          waitForPhase("exit after Ctrl-C");
          await child.stdin.write("\u0003");
        }
      }
    })();
    const errors = new Response(child.stderr).text();
    try {
      const exit = await Promise.race([child.exited, deadline]);
      await observe;
      expect({ exit, errors: await errors }).toEqual({ exit: 0, errors: "" });
      expect(key).toBe(true);
      await new Promise<void>((resolve) => {
        terminal.write("", resolve);
      });
      const buffer = terminal.buffer.active;
      const screen = Array.from(
        { length: terminal.rows },
        (_, row) =>
          buffer
            .getLine(buffer.viewportY + row)
            ?.translateToString(true, 0, terminal.cols) ?? "",
      ).join("\n");
      expect(screen.split("How should fungi reach a model?")).toHaveLength(2);
      expect(screen.split("Which provider's API key?")).toHaveLength(2);
      expect(screen).not.toContain("Enter OpenAI API key");
      expect(screen).not.toContain("Cancelled");
      if (before !== undefined && beforeStat !== undefined) {
        expect((await readFile(credentialPath)).equals(before)).toBe(true);
        const after = await stat(credentialPath, { bigint: true });
        expect({
          ino: after.ino,
          mtime: after.mtimeNs,
          size: after.size,
          mode: after.mode,
        }).toEqual({
          ino: beforeStat.ino,
          mtime: beforeStat.mtimeNs,
          size: beforeStat.size,
          mode: beforeStat.mode,
        });
        expect(
          await createPrivateCredentialStore(credentialPath).list(),
        ).toEqual([{ providerId: "fixture-unrelated", type: "api_key" }]);
      } else expect(await Bun.file(credentialPath).exists()).toBe(false);

      expect(output.slice(output.indexOf("Enter OpenAI API key"))).toContain(
        "Esc to go back",
      );
      expect(output).toContain("Setup not finished. Run fungi to continue.");
      expect(output).toContain("CLI_SETUP_FINISHED");
      expect(
        await hasOnboarding(join(isolated.home, ".fungi/onboarding.json")),
      ).toBe(false);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
      await observe;
      await errors;
      terminal.dispose();
      await isolated.cleanup();
    }
  });
