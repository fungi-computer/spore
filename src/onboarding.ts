import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { emitKeypressEvents, type Key } from "node:readline";
import { Writable, type Readable } from "node:stream";
import { describeAppError } from "@fungi.computer/agar/errors";
import { Cli } from "@fungi.computer/lantern";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import {
  chooseSignInDoor,
  subscriptionNames,
  type SignInDoor,
  type SubscriptionChoice,
} from "./sign-in-choice.js";
import { userFacingCause } from "./panes/conversation/user-facing-cause.js";
import { reportFailure } from "./button/log-event.js";

const appFailure = z.object({ name: z.literal("AppError") });

function signInFailure(cause: unknown): string {
  if (appFailure.safeParse(cause).success)
    return describeAppError(cause).message;
  if (cause instanceof Error && cause.name === "TimeoutError")
    return "Sign-in timed out.";
  if (cause instanceof TypeError && cause.message === "fetch failed")
    return "Could not reach the sign-in service.";
  if (cause instanceof Error && cause.message.trim())
    return userFacingCause(cause.message);
  return "The sign-in service did not answer.";
}

/** The stored door names predate the one-question setup; their meaning is fixed. */
const savedDoor = {
  later: "later",
  subscription: "subscription",
  api_key: "byok",
  fungi: "hosted",
} as const satisfies Record<SignInDoor | "later", string>;

const setupSchema = z.strictObject({
  version: z.literal(1),
  door: z.enum(["later", "subscription", "byok", "hosted"]),
});
const setupPath = () => join(homedir(), ".fungi/onboarding.json");

export async function hasOnboarding(path = setupPath()): Promise<boolean> {
  try {
    setupSchema.parse(JSON.parse(await readFile(path, "utf8")));
    return true;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
      return false;
    throw cause;
  }
}

export type OnboardingOptions = {
  interactive: boolean;
  yes: boolean;
  path?: string;
  /** Terminal input; defaults to this process's stdin. */
  input?: Readable;
  signals?: {
    on(signal: "SIGINT" | "SIGTERM", listener: () => void): void;
    off(signal: "SIGINT" | "SIGTERM", listener: () => void): void;
  };
  write: (message: string) => void;
  /** Run the chosen sign-in on this same screen; the banner is already shown. */
  signIn: (
    door: SignInDoor,
    cli: Cli,
    subscriptions: readonly SubscriptionChoice[],
  ) => Promise<void>;
  /** The subscription sign-ins Local offers, which the doors follow. */
  subscriptions: readonly SubscriptionChoice[];
};

/** Return whether to open the first local Session. Cancel saves nothing. */
export async function runOnboarding(
  options: OnboardingOptions,
): Promise<boolean> {
  if (!options.interactive || options.yes) {
    const subscription =
      options.subscriptions.length === 0
        ? ""
        : `Use your ${subscriptionNames(options.subscriptions)} subscription (recommended), or `;
    options.write(
      `Welcome to fungi. ${subscription}${subscription === "" ? "S" : "s"}ign in to Fungi to use models.\nNext: fungi login · fungi doctor · fungi\n`,
    );
    // A pipe must not silently accept or persist setup choices.
    if (!options.yes) return false;
    await saveSetup(options.path ?? setupPath(), "later");
    return false;
  }
  const cli = new Cli({
    brand: "fungi",
    interactive: options.interactive,
    columns: process.stdout.columns,
    cancelHint: "Esc to go back · Ctrl+C exits setup",
    input: options.input ?? process.stdin,
    output: new Writable({
      write(chunk: string | Uint8Array, _encoding, callback) {
        options.write(chunk.toString());
        callback();
      },
    }),
  });
  cli.info("Shiitake · Your ideas, growing.");
  const outcome = await runSignInDoor({ ...options, cli, allowSkip: true });
  if (outcome.kind === "cancelled") return cancelled(cli, outcome.interrupted);
  await saveSetup(options.path ?? setupPath(), savedDoor[outcome.door]);
  cli.outro("Ready to grow.");
  return true;
}

/** One owner for first-run and standalone sign-in retry/back/interrupt behaviour. */
export async function runSignInDoor(options: {
  cli: Cli;
  allowSkip: boolean;
  input?: OnboardingOptions["input"];
  signals?: OnboardingOptions["signals"];
  subscriptions: OnboardingOptions["subscriptions"];
  signIn: OnboardingOptions["signIn"];
}): Promise<
  | { kind: "signed-in"; door: SignInDoor | "later" }
  | { kind: "cancelled"; interrupted: boolean }
> {
  const cli = options.cli;
  const input = options.input ?? process.stdin;
  const signals = options.signals ?? process;
  const interruption = { requested: false };
  const wasInterrupted = (): boolean => interruption.requested;
  const interrupt = () => {
    interruption.requested = true;
  };
  const keypress = (_text: string, key: Key) => {
    if (key.ctrl && (key.name === "c" || key.name === "d")) interrupt();
  };
  emitKeypressEvents(input);
  input.on("keypress", keypress);
  signals.on("SIGINT", interrupt);
  signals.on("SIGTERM", interrupt);
  try {
    for (;;) {
      const door = await chooseSignInDoor(cli, {
        allowSkip: options.allowSkip,
        subscriptions: options.subscriptions,
      });
      if (wasInterrupted()) return { kind: "cancelled", interrupted: true };
      if (door === undefined) return { kind: "cancelled", interrupted: false };
      if (door !== "later") {
        try {
          await options.signIn(door, cli, options.subscriptions);
        } catch (cause) {
          if (cause instanceof Error && cause.name === "AbortError") {
            if (wasInterrupted())
              return { kind: "cancelled", interrupted: true };
            continue;
          }
          if (wasInterrupted()) return { kind: "cancelled", interrupted: true };
          reportFailure("sign-in", cause);
          cli.warn(
            signInFailure(cause),
            "Choose another sign-in method below, or try again.",
          );
          continue;
        }
      }
      if (wasInterrupted()) return { kind: "cancelled", interrupted: true };
      return { kind: "signed-in", door };
    }
  } finally {
    input.off("keypress", keypress);
    signals.off("SIGINT", interrupt);
    signals.off("SIGTERM", interrupt);
  }
}

function cancelled(cli: Cli, interrupted = false): false {
  cli.cancel(
    interrupted
      ? "Setup not finished. Run fungi to continue."
      : "Setup skipped. Run fungi again whenever you're ready.",
  );
  return false;
}

async function saveSetup(
  path: string,
  door: z.infer<typeof setupSchema>["door"],
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path, JSON.stringify({ version: 1, door }) + "\n", {
    mode: 0o600,
  });
}

/** The part of the model registry first-run setup reads. */
export type ModelAuthCheck = Readonly<{
  getProviders: () => readonly Readonly<{ id: string }>[];
  checkAuth: (providerId: string) => Promise<object | undefined>;
}>;

/** First-run setup is for a person with no model login at all, of any provider. */
export async function modelLoginMissing(
  models: ModelAuthCheck,
  providerId?: string,
): Promise<boolean> {
  try {
    const providers =
      providerId === undefined
        ? models.getProviders().map((provider) => provider.id)
        : [providerId];
    for (const id of providers)
      if ((await models.checkAuth(id)) !== undefined) return false;
    return true;
  } catch (cause) {
    reportFailure("model-login-check", cause);
    return false;
  }
}
