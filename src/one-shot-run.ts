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
  SessionSnapshot,
} from "@fungi.computer/session-wire";
import { userFacingCause } from "./panes/conversation/user-facing-cause.js";
import { asCliFailure, joinedFailure } from "./cli-failure.js";
import { runTuiEffect } from "./effect-boundary.js";
import { reportFailure } from "./button/log-event.js";

const MAX_PROMPT_BYTES = 256 * 1024;

export type OneShotSession = Readonly<{
  command: (input: PromptCommand) => Promise<Accepted>;
  watch: Session["watch"];
  /** Stops this run's own command, never the rest of the conversation. */
  cancel: Session["cancel"];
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

/** The question waiting for a person; `fungi run` has nobody to ask. */
function pendingApproval(extensions: SessionSnapshot["extensions"]) {
  const slot = extensions[mcpFormApprovalContract.id];
  if (slot?.status !== "running") return undefined;
  return Option.getOrUndefined(decodeApprovals(slot.value))?.pending[0];
}

function frameApproval(frame: SessionFrame) {
  if (frame.kind !== "reset" && frame.kind !== "update") return undefined;
  const state = frame.kind === "reset" ? frame.baseline : frame;
  const pending = pendingApproval(state.extensions);
  return pending === undefined
    ? undefined
    : { pending, activity: state.activity };
}

/** Other work, or a question for the person, is ahead of a new prompt. */
function busy({ activity, pending, extensions }: SessionSnapshot): boolean {
  return (
    activity.queue.state !== "idle" ||
    pending.total > 0 ||
    pendingApproval(extensions) !== undefined
  );
}

/** The prompt stays queued behind the person's work; this run ends. */
class OneShotQueued extends Error {
  override readonly name = "OneShotQueued";
  constructor(sessionId: string) {
    super(
      `This conversation is busy or waiting on you, so your prompt is queued and runs after that work. Don't send it again; read the answer with: fungi sessions watch ${sessionId}`,
    );
  }
}

/** The run settled as completed, but its last reply has no words in it. */
class OneShotWithoutAnswer extends Error {
  override readonly name = "OneShotWithoutAnswer";
  constructor(sessionId: string) {
    super(
      `The Agent stopped without an answer, so its work may not be finished. See what it did with: fungi sessions show ${sessionId}`,
    );
  }
}

/** The part of the answer that was printed is not all of it. */
class OneShotAnswerCut extends Error {
  override readonly name = "OneShotAnswerCut";
  constructor(sessionId: string) {
    super(
      `The printed answer is not complete: it reached the model's length limit. Ask for the rest with: fungi run --session ${sessionId} "Go on"`,
    );
  }
}

/** The Agent needs a decision, so an unattended run cannot continue. */
class OneShotApprovalRequired extends Error {
  override readonly name = "OneShotApprovalRequired";
  constructor(pending: NonNullable<ReturnType<typeof pendingApproval>>) {
    const { review, approval } = pending;
    super(
      review === undefined
        ? `This run stopped because the Agent asked for approval: ${approval.record.description.title} fungi run cannot ask you. Open fungi in this folder to answer.`
        : `This run stopped because a command needs your approval: ${review.command}\nfungi run cannot ask you. Open fungi in this folder to answer, or allow every command with: fungi run --yolo`,
    );
  }
}

function writeOutput(output: Output, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      output.write(text, (cause?: Error | null) => {
        if (cause === undefined || cause === null) resolve();
        else reject(cause);
      });
    } catch (cause) {
      reject(asCliFailure(cause, "fungi run output failed"));
    }
  });
}

type CancellationState = {
  requested: boolean;
  /** The accepted command, the only work this run may stop. */
  commandId?: string;
  stopStarted: boolean;
  stopFailure?: Error;
  stopPromise?: Promise<void>;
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
      asCliFailure(cause, "fungi run Session watch close failed"),
    );
  }
  try {
    await observed.changes.return?.();
  } catch (cause) {
    failures.push(asCliFailure(cause, "fungi run Session watch stop failed"));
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

type SettledAnswer = Readonly<{ text: string; cut: boolean }>;

/** The answer after this command's own prompt; undefined when none was stored. */
function settledAnswer(
  { messages }: SettlementState,
  commandId: string,
): SettledAnswer | undefined {
  const ordered = [...messages.values()].sort(
    (a, b) => a.sequence - b.sequence,
  );
  const prompt = ordered.findIndex(
    ({ value, commandId: of }) => of === commandId && value.role === "user",
  );
  if (prompt === -1) return undefined;
  const after = ordered.slice(prompt + 1).map(({ value }) => value);
  const last = after.findLast((message) => message.role === "assistant");
  return last === undefined
    ? undefined
    : { text: lastAnswerText(after), cut: last.stopReason === "length" };
}

function throwIfRequested(cancellation: CancellationState): void {
  if (cancellation.requested) throw new Error("fungi run cancelled");
}

async function consumeSessionSettlement(
  changes: AsyncIterator<SessionFrame>,
  commandId: string,
  sessionId: string,
  cancellation: CancellationState,
): Promise<SettledAnswer> {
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
    if (approval !== undefined) {
      const { queue } = approval.activity;
      // Another client's work got in first: its question is not ours to stop.
      if (
        queue.state !== "idle" &&
        !(queue.state === "running" && queue.commandId === commandId)
      )
        throw new OneShotQueued(sessionId);
      throw new OneShotApprovalRequired(approval.pending);
    }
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
    if (answer.text.trim() === "") throw new OneShotWithoutAnswer(sessionId);
    return answer;
  }
  throw new Error(
    cancellation.requested
      ? "fungi run cancelled"
      : "fungi run Session watch ended before settlement",
  );
}

/**
 * Run exactly one accepted prompt and print only its durable final assistant
 * text. Resolves only for a whole answer, so a script can trust the exit code.
 */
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
    stopStarted: false,
  };
  const failures: Error[] = [];
  let watchCloseFailure: Error | undefined;
  const onSignal = () => {
    if (cancellation.requested) return;
    cancellation.requested = true;
    stopOwnCommand();
    abortController.abort();
  };
  const stopOwnCommand = () => {
    const { commandId } = cancellation;
    if (commandId === undefined || cancellation.stopStarted) return;
    cancellation.stopStarted = true;
    const failed = (cause: unknown) => {
      cancellation.stopFailure = asCliFailure(
        cause,
        "fungi run could not stop its prompt",
      );
    };
    // Async, so a cancel that throws at once is reported the same way.
    const cancel = async () => {
      await session.cancel({ commandId });
    };
    cancellation.stopPromise = cancel().catch(failed);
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
          catch: (cause) => asCliFailure(cause, "fungi run prompt failed"),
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
          catch: (cause) => asCliFailure(cause, "fungi run watch failed"),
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
            catch: (cause) => asCliFailure(cause, "fungi run prompt failed"),
          });
          if (accepted.commandId.length === 0)
            throw new Error("fungi run acceptance correlation failed");
          cancellation.commandId = accepted.commandId;
          if (cancellation.requested) stopOwnCommand();
          return accepted;
        }),
      );
      throwIfRequested(cancellation);
      const { snapshot } = observed.watch;
      if (busy(snapshot)) throw new OneShotQueued(snapshot.sessionId);
      const answer = yield* Effect.tryPromise({
        try: async () => {
          try {
            return await consumeSessionSettlement(
              changes,
              accepted.commandId,
              snapshot.sessionId,
              cancellation,
            );
          } catch (cause) {
            // Nobody will answer, so do not leave the turn waiting behind this
            // exit. The service takes this stop only while the watch is open.
            if (cause instanceof OneShotApprovalRequired) {
              stopOwnCommand();
              await cancellation.stopPromise;
            }
            throw cause;
          }
        },
        catch: (cause) => asCliFailure(cause, "fungi run failed"),
      });
      yield* Effect.tryPromise({
        try: () =>
          writeOutput(
            stdout,
            `${stdout.isTTY === true ? terminalText(answer.text) : answer.text}\n`,
          ),
        catch: (cause) => asCliFailure(cause, "fungi run output failed"),
      });
      if (answer.cut) throw new OneShotAnswerCut(snapshot.sessionId);
    }),
  );
  try {
    await runTuiEffect(program, { signal: abortController.signal });
  } catch (cause) {
    failures.unshift(
      cancellation.requested
        ? new Error("fungi run cancelled")
        : asCliFailure(cause, "fungi run failed"),
    );
  }
  if (cancellation.stopPromise !== undefined) await cancellation.stopPromise;
  if (cancellation.stopFailure !== undefined)
    failures.push(cancellation.stopFailure);
  if (watchCloseFailure !== undefined) failures.push(watchCloseFailure);
  if (failures.length > 0) throw joinedFailure(failures, "fungi run failed");
}
