import {
  LocalAgentSelectionAmbiguous,
  type PrivateLocalAgentChoice,
  type PrivateLocalServiceConnection,
  type PrivateLocalServiceManager,
  type PrivateLocalSessionChoice,
} from "@fungi.computer/truffle/service";
import type { createRoot } from "@opentui/react";
import { defineIdFamily } from "@fungi.computer/cairn/id";
import type { LandingChoice, LandingRenderer } from "./landing.js";

import type { ThemeFrameProps, TuiCliOptions } from "./tui-cli-contract.js";
import { displayText } from "./shell/display-text.js";
import { savedConversations } from "./saved-conversations.js";

export type TuiSessionMount = Pick<
  PrivateLocalServiceConnection,
  | "agentId"
  | "databasePath"
  | "sessionId"
  | "session"
  | "effectiveModel"
  | "sandboxStatus"
  | "otherPathKept"
  | "rebind"
  | "stopAll"
  | "close"
>;

export type TuiSessionPickerRenderer = (
  root: ReturnType<typeof createRoot>,
  sessions: readonly PrivateLocalSessionChoice[],
  onSelect: (index: number) => void,
  onCancel: () => void,
  theme: ThemeFrameProps,
) => void;

/** Idempotency keys for creating a new Session through the Local service. */
export const sessionCreateRequests = defineIdFamily({
  family: "tui-session-create-request",
  version: 1,
  kinds: { request: { prefix: "request" } },
});

export function discoveryProblemMessage(
  problems: readonly {
    kind: "corrupt" | "in_use" | "unreadable" | "folder_gone";
    folder?: string | undefined;
  }[],
) {
  const gone = problems.filter((problem) => problem.kind === "folder_gone");
  const others = problems.filter((problem) => problem.kind !== "folder_gone");
  const messages: string[] = [];
  if (others.length > 0) {
    const counts = new Map<string, number>();
    for (const problem of others)
      counts.set(problem.kind, (counts.get(problem.kind) ?? 0) + 1);
    const details = [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([kind, count]) => `${String(count)} ${kind}`)
      .join(", ");
    messages.push(
      `Skipped ${String(others.length)} saved conversation${others.length === 1 ? "" : "s"} (${details}).`,
    );
  }
  if (gone.length > 0) {
    const folders = [
      ...new Set(gone.map((problem) => problem.folder ?? "its folder")),
    ].join(", ");
    messages.push(
      `Skipped saved conversations whose folder was deleted: ${displayText(folders)}. Run fungi new to start fresh.`,
    );
  }
  return messages.join(" ");
}

export function validateTuiSelection(options: TuiCliOptions): void {
  if (options.connect !== undefined)
    throw new Error(
      "--connect is unavailable; fungi uses the persistent Local service",
    );
  if (options.listen !== undefined)
    throw new Error(
      "--listen is unavailable until the shared Local service exposes client sharing",
    );
  if (
    options.providerId !== undefined ||
    options.modelId !== undefined ||
    options.reasoning !== undefined
  )
    throw new Error(
      "fungi does not take --model, --provider or --reasoning. Open the chat, then choose with /model and /thinking.",
    );
}

/** Select one Session through the persistent Local service without owning it. */
export async function selectTuiSession(input: {
  options: TuiCliOptions;
  serviceManager: PrivateLocalServiceManager;
  discoverSessions?: PrivateLocalServiceManager["discover"] | undefined;
  renderPicker: TuiSessionPickerRenderer;
  renderLanding: LandingRenderer;
  root: ReturnType<typeof createRoot>;
  theme: ThemeFrameProps;
  signal: AbortSignal;
  destroyed: () => boolean;
  onNotice: (message: string) => void;
}): Promise<TuiSessionMount | undefined> {
  const {
    options,
    serviceManager,
    renderPicker,
    root,
    theme,
    signal,
    destroyed,
    onNotice,
  } = input;
  if (options.sessionChoice !== undefined)
    return options.sessionChoice.resume({
      signal,
      mode: options.mode,
    });
  if (
    (options.entry === "landing" || options.entry === "new") &&
    !options.resume
  ) {
    const discover = async () =>
      savedConversations(
        await (input.discoverSessions ?? serviceManager.discover)(
          options.invocationRoot,
          { signal },
        ),
      );
    let discovery = await discover();
    if (discovery.problems.length > 0)
      onNotice(discoveryProblemMessage(discovery.problems));
    // The Agent the new Session belongs to. Several Agents leave it to the
    // person (landing) because the service never picks one for them.
    const readableAgents = () =>
      discovery.agents.filter(
        (candidate) => candidate.unreadable === undefined,
      );
    let agent: PrivateLocalAgentChoice | undefined =
      readableAgents().length > 1 ? undefined : readableAgents()[0];
    const startNew = () => {
      const databasePath = agent?.databasePath;
      if (databasePath === undefined) {
        if (readableAgents().length > 1)
          throw new LocalAgentSelectionAmbiguous(
            readableAgents().map((candidate) => candidate.agentId),
          );
        return serviceManager.connect(
          {
            invocationRoot: options.invocationRoot,
            mode: options.mode,
          },
          { signal },
        );
      }
      return serviceManager.createSession(
        {
          invocationRoot: options.invocationRoot,
          databasePath,
          requestId: sessionCreateRequests.request.generate(),
          mode: options.mode,
        },
        { signal },
      );
    };
    if (
      options.entry === "new" ||
      (discovery.sessions.length === 0 && discovery.agents.length <= 1)
    )
      return startNew();
    if (destroyed()) return undefined;
    const showLanding = (
      sessions: readonly PrivateLocalSessionChoice[],
      agents: readonly PrivateLocalAgentChoice[],
      landingNotice?: string,
    ) =>
      new Promise<LandingChoice | undefined>((resolve) => {
        const cancel = () => {
          done(undefined);
        };
        const done = (picked: LandingChoice | undefined) => {
          signal.removeEventListener("abort", cancel);
          resolve(picked);
        };
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) {
          cancel();
          return;
        }
        input.renderLanding(
          root,
          sessions,
          options.invocationRoot,
          done,
          theme,
          agents,
          landingNotice,
        );
      });
    let landingNotice: string | undefined;
    for (;;) {
      let visible = agent === undefined ? [] : discovery.sessions;
      let choice = await showLanding(visible, discovery.agents, landingNotice);
      landingNotice = undefined;
      if (choice?.kind === "archive") {
        const target = discovery.agents[choice.index];
        if (target === undefined || signal.aborted || destroyed())
          return undefined;
        try {
          await serviceManager.archive(
            {
              invocationRoot: options.invocationRoot,
              agentId: target.agentId,
              archived: true,
            },
            { signal },
          );
        } catch (cause) {
          // An abort ends the selection; anything else is said on the landing.
          if (cause instanceof Error && cause.name === "AbortError")
            throw cause;
          landingNotice =
            cause instanceof Error
              ? cause.message
              : "The Agent could not be archived";
        }
        discovery = await discover();
        agent = readableAgents().length > 1 ? undefined : readableAgents()[0];
        continue;
      }
      if (choice?.kind === "new" && choice.agentIndex !== undefined) {
        const chosen = discovery.agents[choice.agentIndex];
        if (chosen === undefined) return undefined;
        if (chosen.unreadable !== undefined) {
          landingNotice = chosen.unreadable;
          continue;
        }
        agent = chosen;
      }
      if (choice?.kind === "agent") {
        const chosen = discovery.agents[choice.index];
        if (chosen === undefined) return undefined;
        if (chosen.unreadable !== undefined) {
          landingNotice = chosen.unreadable;
          continue;
        }
        agent = chosen;
        visible = discovery.sessions.filter(
          (session) => session.databasePath === chosen.databasePath,
        );
        choice = destroyed() ? undefined : await showLanding(visible, [chosen]);
        if (choice === undefined && !destroyed() && !signal.aborted) {
          // Esc on one Agent's conversations goes back to the Agent list.
          agent = undefined;
          continue;
        }
      }
      if (choice === undefined || destroyed()) return undefined;
      if (choice.kind === "new") return startNew();
      if (choice.kind === "agent") return undefined;
      const picked = visible[choice.index];
      if (picked === undefined) return undefined;
      return picked.resume({
        signal,
        mode: options.mode,
      });
    }
  }
  const discovery =
    options.databasePath === undefined &&
    options.connect === undefined &&
    (options.resume || options.sessionId === undefined)
      ? savedConversations(
          await (input.discoverSessions ?? serviceManager.discover)(
            options.invocationRoot,
            { signal },
          ),
        )
      : undefined;
  if (
    discovery !== undefined &&
    (options.resume || discovery.agents.length > 1)
  ) {
    if (discovery.problems.length > 0)
      onNotice(discoveryProblemMessage(discovery.problems));
    const selected = discovery.sessions[0];
    if (selected === undefined)
      throw new Error(
        discovery.problems.length > 0
          ? discoveryProblemMessage(discovery.problems)
          : "No saved conversations in this folder",
      );
    validateTuiSelection(options);
    if (options.last)
      return selected.resume({
        signal,
        mode: options.mode,
      });
    if (destroyed()) return undefined;
    const picked = await new Promise<PrivateLocalSessionChoice | undefined>(
      (resolve) => {
        const cancel = () => {
          done(undefined);
        };
        const done = (choice: PrivateLocalSessionChoice | undefined) => {
          signal.removeEventListener("abort", cancel);
          resolve(choice);
        };
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) {
          cancel();
          return;
        }
        renderPicker(
          root,
          discovery.sessions,
          (index) => {
            done(discovery.sessions[index]);
          },
          () => {
            done(undefined);
          },
          theme,
        );
      },
    );
    if (picked === undefined || destroyed()) return undefined;
    return picked.resume({
      signal,
      mode: options.mode,
    });
  }
  if (options.connect !== undefined)
    throw new Error(
      "--connect is unavailable; fungi uses the persistent Local service",
    );
  if (options.listen !== undefined)
    throw new Error(
      "--listen is unavailable until the shared Local service exposes client sharing",
    );
  validateTuiSelection(options);
  const selection: Parameters<PrivateLocalServiceManager["connect"]>[0] =
    options.databasePath === undefined
      ? {
          invocationRoot: options.invocationRoot,
          sessionId: options.sessionId,
          mode: options.mode,
        }
      : {
          invocationRoot: options.invocationRoot,
          databasePath: options.databasePath,
          sessionId: options.sessionId,
          mode: options.mode,
        };
  return serviceManager.connect(selection, { signal });
}
