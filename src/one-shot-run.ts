import { lastAnswerText } from "@fungi.computer/mule/assistant-text";
import { terminalText } from "./button/terminal-text.js";
import process from "node:process";
import { StringDecoder } from "node:string_decoder";
import { replayKey } from "@fungi.computer/cairn";
import { mcpFormApprovalContract } from "@fungi.computer/truffle";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  Accepted,
  PromptCommand,
  SessionFrame,
  SessionMessage,
  SessionTerminal,
  Session,
} from "@fungi.computer/session-wire";
import { userFacingCause } from "./panes/conversation/user-facing-cause.js";
import { runTuiEffect } from "./effect-boundary.js";
import { reportFailure } from "./button/log-event.js";

const MAX_PROMPT_BYTES = 256 * 1024;

export type OneShotSession = Readonly<{
  command: (input: PromptCommand) => Promise<Accepted>;
  watch: Session["watch"];
  abort: Session["abort"];
}>;

export type Input = NodeJS.ReadableStream &
  AsyncIterable<Buffer | string> & { isTTY?: boolean };
export type Output = Pick<NodeJS.WritableStream, "write"> & { isTTY?: boolean };
export type Signals = Readonly<{
  on: (signal: NodeJS.Signals, listener: () => void) => void;
  off: (signal: NodeJS.Signals, listener: () => void) => void;
}>;

export type OneShotRunOptions = Readonly<{
  prompt?: string | undefined;
  stdin?: Input | undefined;
  stdout?: Output | undefined;
  signals?: Signals | undefined;
  requestId?: string | undefined;
  /** Existing-host callers must not abort another client's accepted work. */
  abortOnSignal?: boolean | undefined;
}>;

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export async function readOneShotPrompt(
  input: Input = process.stdin,
  signal?: AbortSignal,
): Promise<string> {
  if (input.isTTY === true)
    throw new Error("fungi run requires a prompt or piped stdin");
  let prompt = "";
  let bytes = 0;
  const decoder = new StringDecoder("utf8");
  const iterator = input[Symbol.asyncIterator]();
  let abort: (() => void) | undefined;
  const interrupted =
    signal === undefined
      ? undefined
      : new Promise<never>((_resolve, reject) => {
          abort = () => {
            const reason: unknown = signal.reason;
            reject(
              reason instanceof Error
                ? reason
                : new Error("fungi run cancelled", { cause: reason }),
            );
          };
          signal.addEventListener("abort", abort, { once: true });
        });
  try {
    signal?.throwIfAborted();
    for (;;) {
      const next = iterator.next();
      const result =
        interrupted === undefined
          ? await next
          : await Promise.race([next, interrupted]);
      if (result.done === true) break;
      const buffer = Buffer.isBuffer(result.value)
        ? result.value
        : Buffer.from(result.value);
      bytes += buffer.byteLength;
      if (bytes > MAX_PROMPT_BYTES)
        throw new Error("fungi run prompt is too large");
      prompt += decoder.write(buffer);
    }
  } finally {
    if (abort !== undefined && signal !== undefined)
      signal.removeEventListener("abort", abort);
    try {
      await iterator.return?.();
    } catch (cause) {
      reportFailure("one-shot-prompt-iterator-close", cause);
    }
  }
  prompt += decoder.end();
  if (prompt.length === 0) throw new Error("fungi run prompt is empty");
  return prompt;
}

function frameMessages(frame: SessionFrame): readonly SessionMessage[] {
  if (
    frame.kind === "heartbeat" ||
    frame.kind === "activity" ||
    frame.kind === "progress" ||
    frame.kind === "tool_output"
  )
    return [];
  return frame.kind === "reset" ? frame.baseline.messages : frame.messages;
}

function frameTerminals(frame: SessionFrame): readonly SessionTerminal[] {
  if (
    frame.kind === "heartbeat" ||
    frame.kind === "activity" ||
    frame.kind === "progress" ||
    frame.kind === "tool_output"
  )
    return [];
  return frame.kind === "reset" ? frame.baseline.terminals : frame.terminals;
}

const decodeApprovals = Schema.decodeUnknownOption(
  mcpFormApprovalContract.projection.schema,
);

/** The question a frame shows to a person; `fungi run` has nobody to ask. */
function frameApproval(frame: SessionFrame) {
  if (frame.kind !== "reset" && frame.kind !== "update") return undefined;
  const { extensions } = frame.kind === "reset" ? frame.baseline : frame;
  const slot = extensions[mcpFormApprovalContract.id];
  if (slot?.status !== "running") return undefined;
  return Option.getOrUndefined(decodeApprovals(slot.value))?.pending[0];
}

/** The Agent needs a decision, so an unattended run cannot continue. */
class OneShotApprovalRequired extends Error {
  override readonly name = "OneShotApprovalRequired";
  constructor(pending: NonNullable<ReturnType<typeof frameApproval>>) {
    const { review, approval } = pending;
    super(
      review === undefined
        ? `This run stopped because the Agent asked for approval: ${approval.record.description.title} fungi run cannot ask you. Open fungi in this folder to answer.`
        : `This run stopped because a command needs your approval: ${review.command}\nfungi run cannot ask you. Open fungi in this folder to answer, or allow every command with: fungi run --yolo`,
    );
  }
}

function oneShotFailure(cause: unknown, message: string): Error {
  return cause instanceof Error ? cause : new Error(message, { cause });
}

function throwOneShotFailures(failures: readonly Error[]): void {
  if (failures.length === 0) return;
  const firstFailure = failures[0];
  if (failures.length === 1 && firstFailure !== undefined) throw firstFailure;
  // The first failure ended the run, so its reason is the one a person needs.
  throw new AggregateError(
    failures,
    firstFailure?.message ?? "fungi run failed",
  );
}

function writeOutput(output: Output, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      output.write(text, (cause?: Error | null) => {
        if (cause === undefined || cause === null) resolve();
        else reject(cause);
      });
    } catch (cause) {
      reject(oneShotFailure(cause, "fungi run output failed"));
    }
  });
}

type CancellationState = {
  requested: boolean;
  accepted: boolean;
  abortStarted: boolean;
  abortFailure?: Error;
  abortPromise?: Promise<void>;
};

type ObservedWatch = Readonly<{
  watch: Awaited<ReturnType<OneShotSession["watch"]>>;
  changes: AsyncIterator<SessionFrame>;
}>;

async function closeObservedWatch(
  observed: ObservedWatch,
  failures: Error[],
  setWatchCloseFailure: (failure: Error) => void,
): Promise<void> {
  try {
    await observed.watch.close();
  } catch (cause) {
    setWatchCloseFailure(
      oneShotFailure(cause, "fungi run Session watch close failed"),
    );
  }
  try {
    await observed.changes.return?.();
  } catch (cause) {
    failures.push(oneShotFailure(cause, "fungi run Session watch stop failed"));
  }
}

type SettlementState = Readonly<{
  /** This command's messages and every user message, by sequence. */
  messages: ReadonlyMap<number, SessionMessage>;
  terminal: SessionTerminal | undefined;
}>;

function reduceSettlementState(
  state: SettlementState,
  frame: SessionFrame,
  commandId: string,
): SettlementState {
  const messages = new Map(state.messages);
  for (const message of frameMessages(frame))
    if (message.commandId === commandId || message.value.role === "user")
      messages.set(message.sequence, message);
  let terminal = state.terminal;
  for (const candidate of frameTerminals(frame)) {
    if (candidate.commandId === commandId) terminal = candidate;
  }
  return { messages, terminal };
}

/** The answer after this command's own prompt; undefined when none was stored. */
function settledAnswer(
  { messages }: SettlementState,
  commandId: string,
): string | undefined {
  const ordered = [...messages.values()].sort(
    (a, b) => a.sequence - b.sequence,
  );
  const prompt = ordered.findIndex(
    ({ value, commandId: of }) => of === commandId && value.role === "user",
  );
  if (prompt === -1) return undefined;
  const after = ordered.slice(prompt + 1).map(({ value }) => value);
  return after.some(({ role }) => role === "assistant")
    ? lastAnswerText(after)
    : undefined;
}

function throwIfRequested(cancellation: CancellationState): void {
  if (cancellation.requested) throw new Error("fungi run cancelled");
}

async function consumeSessionSettlement(
  changes: AsyncIterator<SessionFrame>,
  commandId: string,
  cancellation: CancellationState,
): Promise<string> {
  let state: SettlementState = { messages: new Map(), terminal: undefined };
  for await (const frame of { [Symbol.asyncIterator]: () => changes }) {
    throwIfRequested(cancellation);
    if (
      frame.kind === "heartbeat" ||
      frame.kind === "progress" ||
      frame.kind === "tool_output"
    )
      continue;
    const approval = frameApproval(frame);
    if (approval !== undefined) throw new OneShotApprovalRequired(approval);
    state = reduceSettlementState(state, frame, commandId);
    const terminal = state.terminal;
    if (terminal === undefined) continue;
    if (terminal.outcome !== "completed")
      throw new Error(
        terminal.outcome === "failed"
          ? userFacingCause(terminal.diagnostic)
          : `fungi run ${terminal.outcome}`,
      );
    const answer = settledAnswer(state, commandId);
    if (answer === undefined)
      throw new Error("fungi run settled without a durable assistant result");
    return answer;
  }
  throw new Error(
    cancellation.requested
      ? "fungi run cancelled"
      : "fungi run Session watch ended before settlement",
  );
}

/** Run exactly one accepted prompt and print only its durable final assistant text. */
export async function runOneShot(
  session: OneShotSession,
  options: OneShotRunOptions = {},
): Promise<void> {
  const stdout = options.stdout ?? process.stdout;
  const signals = options.signals ?? process;
  const requestId = options.requestId ?? replayKey();
  const abortController = new AbortController();
  const cancellation: CancellationState = {
    requested: false,
    accepted: false,
    abortStarted: false,
  };
  const abortOnSignal = options.abortOnSignal ?? true;
  const failures: Error[] = [];
  let watchCloseFailure: Error | undefined;
  const onSignal = () => {
    if (cancellation.requested) return;
    cancellation.requested = true;
    startSessionAbort();
    abortController.abort();
  };
  const startSessionAbort = () => {
    if (!abortOnSignal || !cancellation.accepted || cancellation.abortStarted)
      return;
    cancellation.abortStarted = true;
    try {
      cancellation.abortPromise = Promise.resolve(session.abort()).then(
        () => undefined,
        (cause: unknown) => {
          cancellation.abortFailure = oneShotFailure(
            cause,
            "fungi run cancellation abort failed",
          );
        },
      );
    } catch (cause) {
      cancellation.abortFailure = oneShotFailure(
        cause,
        "fungi run cancellation abort failed",
      );
    }
  };
  const program = Effect.scoped(
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          signals.on("SIGINT", onSignal);
          signals.on("SIGTERM", onSignal);
        }),
        () =>
          Effect.sync(() => {
            signals.off("SIGINT", onSignal);
            signals.off("SIGTERM", onSignal);
          }),
      );
      const prompt =
        options.prompt ??
        (yield* Effect.tryPromise({
          try: () => readOneShotPrompt(options.stdin, abortController.signal),
          catch: (cause) => oneShotFailure(cause, "fungi run prompt failed"),
        }));
      if (prompt.length === 0) throw new Error("fungi run prompt is empty");
      if (byteLength(prompt) > MAX_PROMPT_BYTES)
        throw new Error("fungi run prompt is too large");
      const observed = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            const watch = await session.watch();
            return {
              watch,
              changes: watch.changes[Symbol.asyncIterator](),
            } satisfies ObservedWatch;
          },
          catch: (cause) => oneShotFailure(cause, "fungi run watch failed"),
        }),
        (value) =>
          Effect.promise(() =>
            closeObservedWatch(value, failures, (failure) => {
              watchCloseFailure = failure;
            }),
          ),
      );
      const { changes } = observed;
      const accepted: Accepted = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const accepted = yield* Effect.tryPromise({
            try: () =>
              session.command({
                type: "prompt",
                delivery: "followUp",
                requestId,
                text: prompt,
              }),
            catch: (cause) => oneShotFailure(cause, "fungi run prompt failed"),
          });
          if (accepted.commandId.length === 0)
            throw new Error("fungi run acceptance correlation failed");
          cancellation.accepted = true;
          if (cancellation.requested) startSessionAbort();
          return accepted;
        }),
      );
      throwIfRequested(cancellation);
      const answer = yield* Effect.tryPromise({
        try: async () => {
          try {
            return await consumeSessionSettlement(
              changes,
              accepted.commandId,
              cancellation,
            );
          } catch (cause) {
            // Nobody will answer, so do not leave the turn waiting behind this
            // exit. The service takes this stop only while the watch is open.
            if (cause instanceof OneShotApprovalRequired) {
              startSessionAbort();
              await cancellation.abortPromise;
            }
            throw cause;
          }
        },
        catch: (cause) => oneShotFailure(cause, "fungi run failed"),
      });
      yield* Effect.tryPromise({
        try: () =>
          writeOutput(
            stdout,
            `${stdout.isTTY === true ? terminalText(answer) : answer}\n`,
          ),
        catch: (cause) => oneShotFailure(cause, "fungi run output failed"),
      });
    }),
  );
  try {
    await runTuiEffect(program, { signal: abortController.signal });
  } catch (cause) {
    failures.unshift(
      cancellation.requested
        ? new Error("fungi run cancelled")
        : oneShotFailure(cause, "fungi run failed"),
    );
  }
  if (cancellation.abortPromise !== undefined) await cancellation.abortPromise;
  if (cancellation.abortFailure !== undefined)
    failures.push(cancellation.abortFailure);
  if (watchCloseFailure !== undefined) failures.push(watchCloseFailure);
  throwOneShotFailures(failures);
}
