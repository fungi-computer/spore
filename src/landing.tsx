import { fungiGreeting } from "./greeting.js";
import { homedir } from "node:os";
import type {
  PrivateLocalAgentChoice,
  PrivateLocalSessionChoice,
} from "@fungi.computer/truffle/service";
import type { PasteEvent } from "@opentui/core";
import type { createRoot } from "@opentui/react";
import { useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useId, useRef, useState } from "react";
import { Picker, isPickerShortcut } from "./button/picker.js";
import { useHostColors } from "./button/dialog-surface.js";
import { fitFooterCaption } from "./button/footer-layout.js";
import { terminalText } from "./button/terminal-text.js";
import { agentLabel } from "./agent-label.js";
import type { ThemeFrameProps } from "./tui-cli-contract.js";
import {
  formatConversationActivity,
  sessionChoiceDisplay,
} from "./session-choice-display.js";
import { useToast } from "./button/toast.js";
import {
  capturePicturePaste,
  type CapturedPicturePaste,
} from "./button/pasted-images.js";

/** What the person picked on the landing screen. */
export type LandingChoice =
  /** `agentIndex` names the Agent when the landing lists several. */
  | Readonly<{
      kind: "new";
      draft?: string;
      paste?: CapturedPicturePaste;
      agentIndex?: number;
    }>
  | Readonly<{ kind: "resume"; index: number }>
  | Readonly<{ kind: "agent"; index: number }>
  /** Archive the highlighted Agent, by its index in the Agent list. */
  | Readonly<{ kind: "archive"; index: number }>;

export type LandingRenderer = (
  root: ReturnType<typeof createRoot>,
  sessions: readonly PrivateLocalSessionChoice[],
  folder: string,
  choose: (choice: LandingChoice | undefined) => void,
  theme: ThemeFrameProps,
  /** More than one Agent: list them to pick from instead of conversations. */
  agents: readonly PrivateLocalAgentChoice[],
  /** Why the last action did nothing, such as an archive refused for a running command. */
  notice?: string,
) => void;

/** Signed-in account and the model a new Session would use. */
export type LandingSummary = Readonly<{
  account: string | undefined;
  model: string | undefined;
  /** One actionable line when the selected model's saved sign-in was refused. */
  recovery?: string | undefined;
  /** A safe, verified cause shown once as a toast, without shifting the rows. */
  issue?: string | undefined;
}>;

export type LandingProps = Readonly<{
  sessions: readonly PrivateLocalSessionChoice[];
  /** With several Agents, the landing lists them; one Agent lists its conversations. */
  agents?: readonly PrivateLocalAgentChoice[] | undefined;
  notice?: string | undefined;
  folder: string;
  loadSummary: (signal: AbortSignal) => Promise<LandingSummary>;
  choose: (choice: LandingChoice | undefined) => void;
}>;

/** A project folder with the home directory shortened to `~`. */
export function displayFolder(folder: string) {
  const home = homedir();
  return folder === home || folder.startsWith(`${home}/`)
    ? `~${folder.slice(home.length)}`
    : folder;
}

function agentActivity(agent: PrivateLocalAgentChoice) {
  const count = `${String(agent.sessionCount)} conversation${agent.sessionCount === 1 ? "" : "s"}`;
  return agent.updatedAt === undefined
    ? count
    : `${count} · ${formatConversationActivity(agent.updatedAt)}`;
}

/** Bare `fungi`: who you are, which model, and your recent conversations. */
export function Landing({
  sessions,
  agents = [],
  notice,
  folder,
  loadSummary,
  choose,
}: LandingProps) {
  const colors = useHostColors();
  const toast = useToast();
  const issueKey = `landing-auth:${useId()}`;
  const renderer = useRenderer();
  const { height, width } = useTerminalDimensions();
  // A changed Agent list restarts the picker, so a highlight is only good
  // for the list it was made in.
  const agentsKey = agents.map(({ agentId }) => agentId).join(",");
  const highlighted = useRef({ agentsKey, index: 0 });
  // A paste or drop starts a conversation; with several Agents listed, it is
  // with the highlighted one.
  useEffect(() => {
    const paste = (event: PasteEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const draft = new TextDecoder().decode(event.bytes);
      const captured = capturePicturePaste(draft);
      const { current } = highlighted;
      choose(
        agents.length > 1
          ? {
              kind: "new",
              draft,
              paste: captured,
              agentIndex: current.agentsKey === agentsKey ? current.index : 0,
            }
          : { kind: "new", draft, paste: captured },
      );
    };
    renderer.keyInput.on("paste", paste);
    return () => {
      renderer.keyInput.off("paste", paste);
    };
  }, [renderer, agents.length, agentsKey, choose]);
  const [summary, setSummary] = useState<LandingSummary | "loading">("loading");
  useEffect(() => {
    const controller = new AbortController();
    loadSummary(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) {
          setSummary(value);
          if (value.issue !== undefined)
            toast.show({
              key: issueKey,
              variant: "error",
              title: "Sign-in needed",
              message: `${value.issue}\n/login · sign in again`,
            });
        }
      },
      () => {
        if (!controller.signal.aborted)
          setSummary({ account: undefined, model: undefined });
      },
    );
    return () => {
      controller.abort();
      toast.dismissKey(issueKey);
    };
  }, [loadSummary, toast, issueKey]);
  const contentWidth = Math.max(1, Math.min(84, width - 4));
  const activityWidth = Math.min(44, Math.max(0, contentWidth - 36));
  const sessionLabels = sessions.map(sessionChoiceDisplay);
  const sessionActivityWidth = Math.min(
    activityWidth,
    Math.max(0, ...sessionLabels.map((label) => Bun.stringWidth(label.when))),
  );
  const signedIn =
    summary !== "loading" &&
    (summary.account !== undefined || summary.model !== undefined);
  const detail = (label: string, value: string, muted = false) => (
    <box flexDirection="row" height={1} flexShrink={0}>
      <text fg={colors.foreground} attributes={2} width={9} flexShrink={0}>
        {label}
      </text>
      <text fg={colors.foreground} attributes={muted ? 2 : 0} wrapMode="none">
        {fitFooterCaption(terminalText(value), Math.max(0, contentWidth - 9))}
      </text>
    </box>
  );
  return (
    <box
      flexDirection="column"
      height={height}
      alignItems="center"
      paddingX={2}
      paddingTop={1}
      backgroundColor={colors.background}
    >
      <box
        flexDirection="column"
        width="100%"
        maxWidth={84}
        flexShrink={1}
        flexGrow={1}
        minHeight={0}
      >
        <box flexDirection="column" flexShrink={0}>
          <text
            fg={colors.primary}
            height={1}
            marginBottom={1}
            alignSelf="flex-start"
          >
            {fungiGreeting}
          </text>
          {summary === "loading" ? (
            <>
              {detail("Account", "Checking…", true)}
              {detail("Model", "Checking…", true)}
            </>
          ) : (
            <>
              {signedIn ? (
                detail("Account", summary.account ?? "Not signed in")
              ) : (
                <text fg={colors.info} wrapMode="word">
                  Not signed in · /login
                </text>
              )}
              {detail(
                "Model",
                summary.model ?? "None yet",
                summary.model === undefined,
              )}
              {summary.recovery === undefined ? null : (
                <text fg={colors.info} height={1} wrapMode="none">
                  {terminalText(summary.recovery)}
                </text>
              )}
            </>
          )}
          {detail("Folder", displayFolder(folder))}
          <text
            fg={colors.foreground}
            attributes={2}
            height={1}
            wrapMode="none"
          >
            {fitFooterCaption("Try local Apps: fungi oyster try", contentWidth)}
          </text>
          {notice === undefined ? null : (
            <text fg={colors.info} marginTop={1} wrapMode="word">
              {terminalText(notice)}
            </text>
          )}
        </box>
        <box flexDirection="column" flexGrow={1} minHeight={0} marginTop={1}>
          {agents.length > 1 ? (
            <Picker
              key={`agents-${agentsKey}`}
              title="Agents in this folder"
              colors={colors}
              descriptionWrap={false}
              descriptionWidth={activityWidth}
              choices={agents.map((agent) => ({
                name: agentLabel(agent, agents),
                description: agentActivity(agent),
              }))}
              hints={[
                { keys: "Enter", label: "open", priority: 0 },
                { keys: "a", label: "archive", priority: 1 },
                { keys: "↑↓", label: "choose", priority: 1 },
                { keys: "Esc", label: "quit", priority: 2 },
              ]}
              onHighlight={(index) => {
                highlighted.current = { agentsKey, index };
              }}
              onKey={(event) => {
                if (event.name !== "a" || event.ctrl || event.meta)
                  return false;
                choose({
                  kind: "archive",
                  index:
                    highlighted.current.agentsKey === agentsKey
                      ? highlighted.current.index
                      : 0,
                });
                return true;
              }}
              onSelect={(index) => {
                choose({ kind: "agent", index });
              }}
              onCancel={() => {
                choose(undefined);
              }}
            />
          ) : (
            <Picker
              key="conversations"
              title={
                sessions.length === 0
                  ? "No conversations in this folder yet"
                  : "Recent conversations"
              }
              colors={colors}
              descriptionWrap={false}
              descriptionWidth={sessionActivityWidth}
              choices={[
                { name: "+ New session" },
                ...sessionLabels.map((label) => ({
                  name: label.title,
                  description: label.when,
                })),
              ]}
              hints={[
                { keys: "Enter", label: "open", priority: 0 },
                { keys: "Type", label: "new message", priority: 0 },
                { keys: "↑↓", label: "choose", priority: 1 },
                { keys: "Esc", label: "quit", priority: 2 },
              ]}
              onKey={(event) => {
                if (
                  isPickerShortcut(event) ||
                  event.ctrl ||
                  event.meta ||
                  Array.from(event.sequence).length !== 1 ||
                  /\p{Cc}/u.test(event.sequence)
                )
                  return false;
                choose({ kind: "new", draft: event.sequence });
                return true;
              }}
              onSelect={(index) => {
                choose(
                  index === 0
                    ? { kind: "new" }
                    : { kind: "resume", index: index - 1 },
                );
              }}
              onCancel={() => {
                choose(undefined);
              }}
            />
          )}
        </box>
      </box>
    </box>
  );
}
