import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { isCancel } from "@fungi.computer/lantern";
import { runOnboarding, hasOnboarding } from "../src/onboarding.js";
import { childHangLimit } from "./child-hang-limit.js";

for (const step of ["subscription", "key"] as const) {
  test(`Ctrl-C exits ${step} setup without a second question or saved choice`, async () => {
    const root = await mkdtemp(join(tmpdir(), "fungi-onboarding-interrupt-"));
    const path = join(root, "onboarding.json");
    const input = new PassThrough();
    let questions = 0;
    let repeatDoor = false;
    let cancelled = false;
    let afterCancel = "";
    let output = "";
    const signals = process.listenerCount("SIGINT");
    try {
      const opened = await runOnboarding({
        interactive: true,
        yes: false,
        input,
        path,
        subscriptions: [
          {
            providerId: "openai",
            name: "ChatGPT",
            label: "Sign in with ChatGPT",
          },
        ],
        write: (text) => {
          output += text;
          if (cancelled) afterCancel += text;
          if (
            text.includes("How should fungi reach a model?") &&
            (questions === 0 || repeatDoor)
          ) {
            repeatDoor = false;
            questions++;
            setTimeout(
              () =>
                input.write(
                  questions === 1
                    ? step === "key"
                      ? "\u001b[B\u001b[B\r"
                      : "\r"
                    : "\u001b",
                ),
              10,
            );
          }
        },
        signIn: async (door, cli) => {
          expect(door).toBe(step === "key" ? "api_key" : "subscription");
          setTimeout(() => {
            cancelled = true;
            input.write("\u0003");
          }, 20);
          const answer =
            step === "key"
              ? await cli.password({ message: "Enter API key" })
              : await cli.select({
                  message: "Which subscription?",
                  options: [
                    { value: "chatgpt", label: "ChatGPT" },
                    { value: "meta", label: "Meta" },
                  ],
                });
          if (isCancel(answer)) {
            repeatDoor = true;
            throw new DOMException("Sign-in cancelled.", "AbortError");
          }
          throw new Error("Interrupt unexpectedly chose a provider");
        },
      });
      expect(opened).toBe(false);
      expect(questions).toBe(1);
      expect(await hasOnboarding(path)).toBe(false);
      expect(output).toContain("Setup not finished. Run fungi to continue.");
      expect(afterCancel).not.toContain("ChatGPT");
      expect(afterCancel).not.toContain("Cancelled");
      expect(input.listenerCount("keypress")).toBe(0);
      expect(process.listenerCount("SIGINT")).toBe(signals);
    } finally {
      input.destroy();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("SIGINT during a device-code wait exits setup without recording a choice", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "fungi-onboarding-device-interrupt-"),
  );
  const child = Bun.spawn(
    [
      process.execPath,
      "--config=/dev/null",
      "--no-env-file",
      join(import.meta.dir, "fixtures/onboarding-device-interrupt.ts"),
    ],
    {
      cwd: root,
      env: { ...process.env, HOME: root },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const ready = Promise.withResolvers<undefined>();

  const observation = { first: false, interrupted: false, backedOut: false };
  let output = "";
  let afterInterrupt = "";
  const observe = (async () => {
    const decoder = new TextDecoder();
    const reader = child.stdout.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      output += text;
      if (observation.interrupted) afterInterrupt += text;
      if (
        !observation.first &&
        output.includes("How should fungi reach a model?")
      ) {
        observation.first = true;
        await child.stdin.write("\r");
      }
      if (output.includes("DEVICE_WAIT_READY")) ready.resolve(undefined);
      // Let the old broken loop terminate so the assertion, not a hung child, proves it wrong.
      if (
        observation.interrupted &&
        !observation.backedOut &&
        afterInterrupt.includes("How should fungi reach a model?")
      ) {
        observation.backedOut = true;
        await child.stdin.write("\u001b");
      }
    }
  })();
  const errors = new Response(child.stderr).text();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      ready.promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error("Timed out: the device fixture did not become ready"),
          );
        }, childHangLimit);
      }),
    ]);
    clearTimeout(timer);
    observation.interrupted = true;
    child.kill("SIGINT");
    const exit = await Promise.race([
      child.exited,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Timed out: SIGINT did not finish setup"));
        }, childHangLimit);
      }),
    ]);
    await observe;
    expect({ exit, errors: await errors }).toEqual({ exit: 0, errors: "" });
    expect(output).toContain("Setup not finished. Run fungi to continue.");
    expect(afterInterrupt).not.toContain("How should fungi reach a model?");
    expect(output).toContain("SETUP_RESULT false");
    expect(await hasOnboarding(join(root, ".fungi/onboarding.json"))).toBe(
      false,
    );
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    await observe;
    await errors;
    await rm(root, { recursive: true, force: true });
  }
});
