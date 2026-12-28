import {
  sandboxFullAccessNotice,
  savedFullAccessIgnoredNotice,
  otherPathKeptNotice,
  type PrivateLocalRuntimeHostOptions,
} from "@fungi.computer/truffle";
import {
  createPrivateLocalServiceManager,
  type PrivateLocalServiceConnection,
  type PrivateLocalServiceManager,
  type PrivateLocalServiceSelection,
} from "@fungi.computer/truffle/service";
import type { TuiCliDependencies } from "./cli-runtime.js";
import { runOneShot, type OneShotRunOptions } from "./one-shot-run.js";
import { savedConversations } from "./saved-conversations.js";
import { asCliFailure, combinedCliFailure } from "./cli-failure.js";

export type OneShotCliOptions = Readonly<{
  invocationRoot: string;
  databasePath?: string | undefined;
  mode?: PrivateLocalServiceSelection["mode"];
  /** Agent id from `--agent`; resolved to its saved store through discovery. */
  agentId?: string | undefined;
  /** Conversation from `--session`: an ID or a unique prefix of one. */
  sessionId?: string | undefined;
  fungiMcp?: Parameters<PrivateLocalServiceManager["connect"]>[0]["fungiMcp"];
  providerId?: string | undefined;
  modelId?: string | undefined;
  reasoning?: PrivateLocalRuntimeHostOptions["reasoning"];
  prompt?: string | undefined;
  stdin?: OneShotRunOptions["stdin"];
  stdout?: OneShotRunOptions["stdout"];
  stderr?: OneShotRunOptions["stdout"];
  signals?: OneShotRunOptions["signals"];
  requestId?: string;
  connect?: string | undefined;
}>;

/** The saved store of the folder's Agent named by `--agent`. */
async function agentDatabasePath(
  manager: PrivateLocalServiceManager,
  invocationRoot: string,
  agentId: string,
  signal: AbortSignal,
) {
  const { agents } = await manager.discover(invocationRoot, { signal });
  const agent = agents.find((candidate) => candidate.agentId === agentId);
  if (agent === undefined)
    throw new Error(
      agents.length === 0
        ? `No Agent ${agentId} in this folder; it has no saved Agents`
        : `No Agent ${agentId} in this folder; choose one of ${agents.map((candidate) => candidate.agentId).join(", ")}`,
    );
  return agent.databasePath;
}

/** The saved conversation named by `--session`, and the store that holds it. */
async function namedConversation(
  manager: PrivateLocalServiceManager,
  options: OneShotCliOptions & { sessionId: string },
  signal: AbortSignal,
) {
  const databasePath =
    options.agentId === undefined
      ? options.databasePath
      : await agentDatabasePath(
          manager,
          options.invocationRoot,
          options.agentId,
          signal,
        );
  const discovery = await manager.discover(options.invocationRoot, { signal });
  const inStore = (session: (typeof discovery.sessions)[number]) =>
    databasePath === undefined || session.databasePath === databasePath;
  // As fungi sessions resume does: a whole ID names any Session, a prefix only
  // a conversation the list shows.
  const exact = discovery.sessions
    .filter(inStore)
    .find((session) => session.sessionId === options.sessionId);
  const matches =
    exact === undefined
      ? savedConversations(discovery)
          .sessions.filter(inStore)
          .filter((session) => session.sessionId.startsWith(options.sessionId))
      : [exact];
  const [match, ...others] = matches;
  if (match === undefined)
    throw new Error(
      `No conversation ${options.sessionId} in this folder; run fungi sessions list`,
    );
  if (others.length > 0)
    throw new Error(
      `${options.sessionId} matches ${String(matches.length)} conversations; use more characters`,
    );
  return { databasePath: match.databasePath, sessionId: match.sessionId };
}

/** Open one private local Session, run one prompt, then close this client. */
export async function runOneShotCli(
  options: OneShotCliOptions,
  overrides: Partial<TuiCliDependencies> = {},
): Promise<void> {
  const dependencies = {
    createServiceManager: () => createPrivateLocalServiceManager(),
    runOneShot,
    ...overrides,
  };
  let host: PrivateLocalServiceConnection | undefined;
  let initiating: Error | undefined;
  const connectAbort = new AbortController();
  const onConnectSignal = () => {
    connectAbort.abort();
  };
  try {
    if (options.connect === undefined) {
      if (
        options.providerId !== undefined ||
        options.modelId !== undefined ||
        options.reasoning !== undefined
      )
        throw new Error(
          "fungi run does not take --model, --provider or --reasoning. It uses the Agent's own model.",
        );
      const manager = dependencies.createServiceManager();
      const signals = options.signals ?? process;
      signals.on("SIGINT", onConnectSignal);
      signals.on("SIGTERM", onConnectSignal);
      try {
        const target =
          options.sessionId === undefined
            ? {
                databasePath:
                  options.agentId === undefined
                    ? options.databasePath
                    : await agentDatabasePath(
                        manager,
                        options.invocationRoot,
                        options.agentId,
                        connectAbort.signal,
                      ),
              }
            : await namedConversation(
                manager,
                { ...options, sessionId: options.sessionId },
                connectAbort.signal,
              );
        const selection: Parameters<PrivateLocalServiceManager["connect"]>[0] =
          {
            ...target,
            invocationRoot: options.invocationRoot,
            mode: options.mode,
            fungiMcp: options.fungiMcp,
          };
        host = await manager.connect(selection, {
          signal: connectAbort.signal,
        });
      } finally {
        signals.off("SIGINT", onConnectSignal);
        signals.off("SIGTERM", onConnectSignal);
      }
      if (connectAbort.signal.aborted) throw new Error("fungi run cancelled");
    } else {
      throw new Error(
        "--connect is unavailable; fungi uses the persistent Local service",
      );
    }
    const activeHost = host;
    if (activeHost.otherPathKept === true)
      (options.stderr ?? process.stderr).write(`${otherPathKeptNotice}\n`);
    // Nobody is watching a footer here: say once that nothing is sandboxed.
    const sandbox = await activeHost.sandboxStatus();
    if (sandbox.savedFullAccessIgnored === true)
      (options.stderr ?? process.stderr).write(
        `${savedFullAccessIgnoredNotice}\n`,
      );
    if (sandbox.mode === "full-access" && sandbox.reason !== undefined)
      (options.stderr ?? process.stderr).write(
        `${sandboxFullAccessNotice(sandbox.reason).what}\n`,
      );
    await dependencies.runOneShot(activeHost.session, {
      prompt: options.prompt,
      stdin: options.stdin,
      stdout: options.stdout,
      signals: options.signals,
      requestId: options.requestId,
    });
  } catch (cause) {
    initiating = asCliFailure(cause, "Local one-shot run failed");
  }
  const cleanupFailures: Error[] = [];
  try {
    await host?.close();
  } catch (cause) {
    cleanupFailures.push(asCliFailure(cause, "Local TUI host close failed"));
  }
  if (initiating !== undefined || cleanupFailures.length > 0)
    throw combinedCliFailure(initiating, cleanupFailures);
}
