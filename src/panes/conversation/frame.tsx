import { useTerminalUpdateStatus } from "../../button/index.js";
import {
  deletedFolderNotice,
  failureNeedsFolder,
  failureNeedsLogin,
} from "./user-facing-cause.js";
import { withTerminalGoalHint } from "./goal-client.js";
import type {
  KeyEvent,
  ScrollBoxRenderable,
  TextareaRenderable,
} from "@opentui/core";
import {
  cardKeysDelay,
  useApprovalAwaiting,
  formatContextUsage,
  formatModelWithLevel,
} from "@fungi.computer/parakeet/headless";
import {
  ApprovalBox,
  isPrintableKey,
  tuiDraftStorage,
} from "../../button/index.js";
import {
  giveKeys,
  noKeyPanels,
  questionArrived,
  settleKeys,
} from "./key-owner.js";
import type { HeldKeys, KeyOwner } from "./key-owner.js";
import {
  messageDisplayAuthor,
  terminalText,
  terminalCellWidth,
  fitFooterCaption,
  sigilGutterText,
  sigilGutterTotalWidth,
  sandboxStartNotice,
} from "../../button/index.js";
import { TerminalClientRows, useClientRowCommands } from "./client-rows.js";
import type { RowV1 } from "@fungi.computer/gills";
import type {
  ClientEntryV1,
  TuiPresentation,
  StopAllResult,
  TuiSandboxSource,
} from "../../button/index.js";
import {
  usePaneKit,
  useSendNowKey,
  usePaneViewport,
  usePaneFocused,
  usePanePresentation,
  usePaneKeyboard,
  useToast,
} from "../../button/index.js";
import { defineIdFamily } from "../../button/index.js";
import type { WhistleContributionLease } from "@fungi.computer/whistle";
import {
  ParakeetProvider,
  useComposer,
  useParakeetKeySettings,
  useClientContributions,
  useTimeline,
  placeClientTimeline,
  useSlashCommands,
  parseSlashDraft,
  slashRegistry,
  useStatus,
  useLastSessionReplyAt,
  type ParakeetCommandRuntime,
  type ParakeetDraftIdentity,
  type ParakeetSession,
  type ParakeetInteractions,
  type ParakeetToast,
  type SlashCommandController,
  type ReloadSource,
} from "@fungi.computer/parakeet/headless";
import {
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useId,
  useSyncExternalStore,
} from "react";

import { TerminalComposer } from "./terminal-composer.js";
import {
  PictureChips,
  persistDraftPicture,
  usePictureAttachments,
} from "../../button/index.js";
import { stopAllFailure, stopAllSummary } from "./stop-all-summary.js";
import {
  useTerminalCancellation,
  useTerminalBindings,
} from "./terminal-controls.js";
import { useThemeControls } from "../../button/index.js";
import { saveThemePreference, type ThemeName } from "../../button/index.js";
import { useSessionControls } from "./session-controls.js";
import { useReloadControls } from "./reload-controls.js";
import { sessionStateLabel } from "./session-state-label.js";
import {
  footerLayout,
  PaneStatusLine,
  usePaneStatus,
  type PaneStatusItem,
  type PaneTone,
} from "../../button/index.js";
import type { TuiModelSource } from "../../button/index.js";
import {
  useModelControls,
  usePermissionsControls,
} from "../../button/index.js";
import {
  AwaitingDecisionBox,
  useInteractionDialog,
} from "../../button/index.js";
import {
  homeFolder,
  MAX_APPROVAL_DENIAL_NOTE_LENGTH,
  McpFormApprovals,
  type McpApprovalSource,
} from "../../button/index.js";
import { SlashCompletionList } from "../../button/index.js";
import {
  SignInRequiredContext,
  TerminalTranscript,
  type EmptyConversationState,
} from "./transcript.js";
import { reportFailure } from "../../button/index.js";
import type {
  ServiceRebind,
  DialogHandle,
  DialogRender,
} from "../../button/index.js";
import {
  ServiceRecoveryContent,
  useServiceRecovery,
} from "./service-recovery.js";

function reportApprovalFailure(cause: unknown) {
  reportFailure("mcp-approval-answer", cause);
}

const recoveryRequests = defineIdFamily({
  family: "tui-error-recovery",
  version: 1,
  kinds: { request: { prefix: "request" } },
});

export type TuiFrameProps = Readonly<{
  /** The project folder as shown to the person (home shortened to `~`). */
  folder?: string | undefined;
  interactionStore?: ParakeetInteractions | undefined;
  mcpApprovals?: McpApprovalSource | undefined;
  clients?: readonly ClientEntryV1[] | undefined;
  onOpen?:
    ((target: NonNullable<RowV1["open"]>) => void | Promise<void>) | undefined;
  /** The terminal's Whistle runtime; Parakeet adds its commands to it. */
  commands: ParakeetCommandRuntime;
  onExit?: (() => void) | undefined;
  onStopAll?: (() => Promise<StopAllResult>) | undefined;
  session: ParakeetSession;
  draftIdentity?: ParakeetDraftIdentity | undefined;
  initialTheme?: ThemeName | undefined;
  onThemeConfirm?: ((theme: ThemeName) => Promise<void>) | undefined;
  themeError?: string | undefined;
  modelSource?: TuiModelSource | undefined;
  sandboxSource?: TuiSandboxSource | undefined;
  /** The owner's current title, read when the derived title comes back. */
  sessionTitle?:
    ((signal: AbortSignal) => Promise<string | undefined>) | undefined;
  /** Show a title `/name` just saved; null means the derived title is back. */
  onTitled?: ((title: string | null) => void | Promise<void>) | undefined;
  /** Host-owned categories `/reload` reports beside the pane's own refreshes. */
  reloadSources?: readonly ReloadSource[] | undefined;
  onResume?: (() => void | Promise<void>) | undefined;
  onNew?: (() => void | Promise<void>) | undefined;
  onForked?: ((sessionId: string) => void | Promise<void>) | undefined;
  inputHandoff?:
    import("../../button/index.js").TerminalInputHandoff | undefined;
  onObservationUnavailable?: (() => boolean | Promise<boolean>) | undefined;
  /** Point this pane at the service service.json now names; absent for remote Sessions. */
  onRebindService?:
    | ((signal: AbortSignal, restart?: boolean) => Promise<ServiceRebind>)
    | undefined;
  initialCommandErrors?: readonly string[] | undefined;
  initialCommandNotice?: string | undefined;
}>;

const statusColors = {
  idle: "success",
  waiting_for_you: "success",
  unknown: "muted",
  responding: "success",
  sending: "success",
  streaming: "success",
  thinking: "warning",
  queued: "warning",
  retrying: "warning",
  cancelling: "warning",
  running_tool: "warning",
  compacting: "warning",
  connecting: "warning",
  disconnected: "error",
  error: "error",
} as const;

export type TuiFrameContentProps = TuiFrameProps &
  Readonly<{
    applicationCommands: Readonly<{
      lease: WhistleContributionLease;
      exit: () => void;
    }>;
  }>;

export function TuiFrameContent({
  session,
  draftIdentity,
  ...props
}: TuiFrameContentProps) {
  const toast = useToast();
  // A Parakeet toast's action becomes the terminal toast's own action.
  const showToast = useCallback(
    ({ action, ...rest }: ParakeetToast) => {
      toast.show({
        ...rest,
        duration: rest.variant === "error" ? "until-dismissed" : undefined,
        action:
          action === undefined
            ? undefined
            : { label: action.label, run: action.onSelect },
      });
    },
    [toast],
  );
  // The terminal reopens a lost watch itself (it re-reads the service, which
  // may be back on a new port), so Parakeet reports the loss and stays out.
  const ownRecovery = useMemo(
    () => ({ ...session, reopensOnLoss: false }),
    [session],
  );
  const terminalClients = useMemo(
    () => props.clients?.map(withTerminalGoalHint),
    [props.clients],
  );
  return (
    <ParakeetProvider
      session={ownRecovery}
      draftStorage={tuiDraftStorage}
      persistDraftImage={persistDraftPicture}
      draftIdentity={draftIdentity}
      clients={terminalClients}
      interactionStore={props.interactionStore}
      authorOf={messageDisplayAuthor}
      onToast={showToast}
    >
      <TuiFrameConversation {...props} session={session} />
    </ParakeetProvider>
  );
}

const busyStatuses = new Set([
  "cancelling",
  "queued",
  "retrying",
  "sending",
  "streaming",
  "thinking",
  "unknown",
]);

/** A footer notice: the dot owns a fixed column, so wrapped text never runs under it. */
function FooterNotice({
  color,
  inset,
  children,
  oneLine = false,
}: Readonly<{
  color: TuiPresentation["colors"]["error"];
  inset: number;
  children: string;
  oneLine?: boolean;
}>) {
  return (
    <box flexDirection="row" marginX={inset}>
      <text width={sigilGutterTotalWidth} flexShrink={0} fg={color}>
        {sigilGutterText("●")}
      </text>
      <text
        flexGrow={1}
        flexShrink={1}
        fg={color}
        wrapMode={oneLine ? "none" : "word"}
      >
        {children}
      </text>
    </box>
  );
}

function TuiFrameConversation({
  commands,
  interactionStore,
  mcpApprovals,
  applicationCommands,
  onExit,
  onStopAll,
  session,
  onOpen,
  initialTheme = "terminal",
  onThemeConfirm = saveThemePreference,
  themeError,
  modelSource,
  sandboxSource,
  folder,
  onTitled,
  reloadSources,
  onResume,
  onNew,
  onForked,
  inputHandoff,
  onObservationUnavailable,
  onRebindService,
  initialCommandErrors,
  initialCommandNotice,
}: TuiFrameContentProps) {
  const panelInstanceId = useId();
  const kit = usePaneKit();
  const sendNowKey = useSendNowKey();
  // A prompt refused for holding a key points at /login, where the terminal
  // keeps keys safely (the Vault takes this over when it exists).
  useParakeetKeySettings(
    useMemo(
      () => ({
        label: "Add it with /login",
        onSelect: () => {
          void commands
            .execute({ namespace: "account", id: "login" }, { origin: "slash" })
            .catch((cause: unknown) => {
              reportFailure("open-login-from-secret-refusal", cause);
            });
        },
      }),
      [commands],
    ),
  );
  const stopAll =
    onStopAll === undefined
      ? undefined
      : async () => {
          // Both keyboard and slash callers share the same notification owner.
          // A rejected transport/discovery request must not become a notice.
          try {
            kit.toast(stopAllSummary(await onStopAll()));
          } catch (cause) {
            reportFailure("session-stop-all", cause);
            kit.toast(stopAllFailure(cause));
          }
        };
  const focused = usePaneFocused();
  const { width, height } = usePaneViewport();
  const dialogOpen = useSyncExternalStore(
    kit.dialogs.open.subscribe,
    kit.dialogs.open.read,
  );
  const dialog = {
    show: kit.dialogs.show,
    dismiss: kit.dialogs.dismiss,
    isOpen: dialogOpen,
  };
  const toast = useToast();
  const composer = useComposer();
  useEffect(
    () =>
      kit.sessions.registerDraftCheckpoint?.(session, composer.checkpointDraft),
    [kit.sessions, session, composer.checkpointDraft],
  );
  const updateStatus = useTerminalUpdateStatus();
  const sessionStatus = useStatus();
  const lastReplyAt = useLastSessionReplyAt();
  const contributions = useClientContributions();
  const timeline = useTimeline();
  const placed = useMemo(
    () =>
      placeClientTimeline(
        contributions,
        timeline.commandAnchors,
        timeline.positionAnchors,
      ),
    [contributions, timeline.commandAnchors, timeline.positionAnchors],
  );
  const rowActions = useClientRowCommands(commands, onOpen);
  // Attention rows expose their own advertised commands; the pane stays
  // independent of extension protocols and never opens a prompt on arrival.
  const allAttention = contributions.flatMap(({ entryId, value }) =>
    value.panel
      .filter(
        (row) => row.tone === "attention" && (row.actions?.length ?? 0) > 0,
      )
      .map((row) => ({ entryId, row, key: JSON.stringify([entryId, row.id]) })),
  );
  // A row that asks for a decision belongs to the composer's queue, not to
  // this row-by-row selection.
  const asksForDecision = (row: (typeof allAttention)[number]["row"]) =>
    row.actions?.some((action) => action.awaiting !== undefined) === true;
  const attentionRows = allAttention.filter(({ row }) => !asksForDecision(row));
  const [attentionKey, setAttentionKey] = useState<string | null>(null);
  // The one part of this conversation that has the keys, and nothing else says so.
  const [heldKeys, setHeldKeys] = useState<HeldKeys>({
    owner: "message",
    panels: noKeyPanels,
  });
  const take = (to: KeyOwner) => {
    setHeldKeys((held) => giveKeys(held, to));
  };
  const attentionIndex = Math.max(
    0,
    attentionRows.findIndex((item) => item.key === attentionKey),
  );
  const selectedAttention = attentionRows[attentionIndex];
  const serviceRecovery = useServiceRecovery({
    observation: sessionStatus.observation.status,
    reconnect: sessionStatus.reconnect,
    onObservationUnavailable,
    rebindService: onRebindService,
    lastReplyAt,
    turnRunning: sessionStatus.status !== "idle",
  });
  const [recoveryCollapsed, setRecoveryCollapsed] = useState(false);
  useEffect(() => {
    if (serviceRecovery === undefined) setRecoveryCollapsed(false);
  }, [serviceRecovery === undefined]);
  // Footer rows are the last state the service reported, such as "3 working".
  // Once the service is lost they are stale, and nothing in them is running:
  // show only the recovery notice until a fresh snapshot arrives.
  const footerContributions =
    serviceRecovery === undefined ? contributions : [];
  const themeControls = useThemeControls(dialog, {
    commands,
    initialTheme,
    initialError: themeError,
    confirm: onThemeConfirm,
  });
  const { presentation } = themeControls;
  usePanePresentation(presentation);
  const { colors, surface } = presentation;
  const recoveryDialog = useRef<DialogHandle | undefined>(undefined);
  const canShowRecovery =
    !dialogOpen || recoveryDialog.current?.isCurrent() === true;
  const showRecovery =
    serviceRecovery !== undefined && !recoveryCollapsed && canShowRecovery;
  const recoveryPhase = serviceRecovery?.phase;
  const recoveryMessage =
    serviceRecovery?.phase === "incompatible"
      ? serviceRecovery.message
      : undefined;
  const recoveryAlive =
    serviceRecovery?.phase === "stuck" ? serviceRecovery.alive : undefined;
  const recoverySeconds =
    serviceRecovery?.phase === "stuck" ? serviceRecovery.seconds : 0;
  const recoveryError =
    serviceRecovery?.phase === "stuck" ? serviceRecovery.lastError : undefined;
  const recoveryRestart =
    serviceRecovery?.phase === "stuck" ? serviceRecovery.restart : undefined;
  useEffect(() => {
    if (!showRecovery) return;
    return () => {
      const handle = recoveryDialog.current;
      recoveryDialog.current = undefined;
      handle?.dismiss();
    };
  }, [showRecovery]);
  useEffect(() => {
    if (!showRecovery || recoveryPhase === undefined) return;
    const view =
      recoveryPhase === "incompatible"
        ? { phase: recoveryPhase, message: recoveryMessage ?? "" }
        : recoveryPhase === "stuck"
          ? {
              phase: recoveryPhase,
              alive: recoveryAlive,
              seconds: recoverySeconds,
              lastError: recoveryError,
              restart: recoveryRestart,
            }
          : { phase: recoveryPhase };
    const render: DialogRender = (active) => (
      <ServiceRecoveryContent
        view={view}
        viewport={{ width, height }}
        colors={colors}
        onClose={active.dismiss}
      />
    );
    // Refresh the existing modal through its owner. New facts must not replace
    // the Picker, restore composer focus, or discard a control's local state.
    if (recoveryDialog.current?.isCurrent()) {
      recoveryDialog.current.update(render);
      return;
    }
    const handle = dialog.show(render, {
      onDismiss: () => {
        if (recoveryDialog.current !== handle) return;
        recoveryDialog.current = undefined;
        setRecoveryCollapsed(true);
      },
    });
    recoveryDialog.current = handle;
  }, [
    showRecovery,
    recoveryPhase,
    recoveryMessage,
    recoveryAlive,
    recoverySeconds,
    recoveryError,
    recoveryRestart,
    dialog.show,
    colors,
    width,
    height,
  ]);
  const modelControls = useModelControls({ source: modelSource, commands });
  const { status: sandboxStatus, refresh: refreshSandbox } =
    usePermissionsControls({ source: sandboxSource, commands, dialog, colors });
  useEffect(() => {
    if (sandboxSource !== undefined) void refreshSandbox();
  }, [
    sandboxSource,
    sessionStatus.status,
    sessionStatus.commandId,
    refreshSandbox,
  ]);
  useReloadControls({
    commands,
    refreshModels: modelControls.refresh,
    refreshColors: presentation.refresh,
    hostSources: reloadSources,
  });
  const slash = useSlashCommands({
    commands,
    origin: "slash",
    keys: { scroll: "PgUp/PgDn", queue: "Tab" },
    busy: busyStatuses.has(sessionStatus.status),
    interactionStore,
    hasModel: () => modelControls.selectedModel !== undefined,
    localApps: true,
    showCommands: async () => {
      const outcome = await commands.execute(
        { namespace: "shell", id: "command-line" },
        {
          origin: "slash",
        },
      );
      if (outcome.status !== "handled")
        throw new Error(
          outcome.status === "failed"
            ? outcome.error.message
            : "Commands are unavailable.",
        );
    },
  });
  const { store } = slash;
  const inspection = slash.interactions.inspection;
  const inspectedRow =
    inspection === undefined
      ? undefined
      : contributions
          .find((entry) => entry.entryId === inspection.entryId)
          ?.value.panel.find(
            (row) =>
              row.id === inspection.rowId && row.inspection !== undefined,
          );
  // A card sits above the composer, never over it. Who has the keys is settled
  // while rendering, so no key can land on a part that just lost them.
  const takeover = slash.awaiting.current;
  const approvals = slash.interactions.approvals;
  const approval = approvals.current;
  const keys = settleKeys(heldKeys, {
    approvals: approvals.cards.map(({ key }) => key),
    approval: approval?.key,
    question: takeover?.key,
    requests: slash.interactions.awaiting.requests,
    plan: inspectedRow === undefined ? undefined : inspection,
    attention: selectedAttention !== undefined,
    draft: composer.draft !== "",
  });
  if (keys !== heldKeys) setHeldKeys(keys);
  const { owner, arriving } = keys;
  useEffect(() => {
    if (arriving !== true) return;
    const timer = setTimeout(() => {
      setHeldKeys(questionArrived);
    }, cardKeysDelay);
    return () => {
      clearTimeout(timer);
    };
  }, [arriving, takeover?.key]);
  const paused = !focused || dialog.isOpen;
  const showingAttention = owner === "attention";
  const inspectionScroll = useRef<ScrollBoxRenderable>(null);
  const inspectionRows = inspectedRow?.inspection?.rows;
  const [inspectionContent, setInspectionContent] = useState<
    Readonly<{
      rows: typeof inspectionRows;
      width: number;
      height: number;
    }>
  >();
  useLayoutEffect(() => {
    if (inspectionRows === undefined) return;
    const stop = kit.rendering.afterFrame(() => {
      const scroll = inspectionScroll.current;
      if (scroll !== null)
        setInspectionContent({
          rows: inspectionRows,
          width,
          height: scroll.scrollHeight,
        });
    });
    kit.rendering.requestFrame();
    return stop;
  }, [kit.rendering, inspectionRows, width]);
  const inspectionBodyHeight = Math.max(
    1,
    Math.min(
      12,
      Math.floor(height / 2) - 1,
      inspectionContent !== undefined &&
        inspectionContent.rows === inspectionRows &&
        inspectionContent.width === width
        ? inspectionContent.height
        : (inspectionRows?.length ?? 1),
    ),
  );
  const inspectionHeader = [
    inspectedRow?.inspection?.title,
    inspectedRow?.detail,
  ]
    .filter(Boolean)
    .join(" · ");
  const inspectionHints =
    owner === "plan" && !paused ? "↑/↓ scroll · Esc close" : "";
  const editor = useRef<TextareaRenderable>(null);
  const pictures = usePictureAttachments({
    draft: composer.draft,
    images: composer.images,
    setImages: composer.setImages,
    recalled: composer.recallState.kind === "restored",
    editor,
    seesImages: modelControls.seesImages,
    dialog,
    colors,
  });
  useEffect(() => {
    if (composer.omittedImages > 0)
      toast.show({
        key: "tui-picture-omitted",
        variant: "error",
        message: "Unapproved picture left out. Attach it again.",
        duration: "until-dismissed",
      });
  }, [composer.omittedImages, toast]);
  // A command leaves the pictures where they are, so `/model` still runs.
  const sendWithPictures = (send: () => void) => {
    pictures.send(
      send,
      () =>
        parseSlashDraft(
          slashRegistry(commands.snapshot()),
          editor.current?.plainText ?? "",
        ).kind === "prompt",
    );
  };
  /** Hand a letter typed on a card or a panel to the message, nothing lost. */
  const typeMessage = (event: KeyEvent) => {
    take("message");
    editor.current?.focus();
    editor.current?.handleKeyPress(event);
  };
  usePaneKeyboard((event) => {
    if (paused || slash.interactions.open !== undefined) return false;
    const { name } = event;
    if (name === "up" && event.meta) {
      if (slash.awaiting.total > 0) store.awaiting.focus();
      else if (selectedAttention !== undefined) take("attention");
      else return false;
      return true;
    }
    if (owner !== "attention" && owner !== "plan") return false;
    if (name === "tab") {
      take(event.shift && approval !== undefined ? "approval" : "message");
      return true;
    }
    if (owner === "plan") {
      if (name === "escape") {
        store.inspect(undefined);
        return true;
      }
      if (/^(?:up|down|pageup|pagedown)$/u.test(name)) {
        inspectionScroll.current?.scrollBy(
          name.endsWith("up") ? -1 : 1,
          name.startsWith("page") ? "viewport" : "step",
        );
        return true;
      }
    } else if (selectedAttention !== undefined) {
      if (name === "escape" || (name === "down" && event.meta)) {
        take("message");
        return true;
      }
      if (name === "up" || name === "down") {
        const next =
          attentionRows[
            (attentionIndex + (name === "up" ? -1 : 1) + attentionRows.length) %
              attentionRows.length
          ];
        if (next !== undefined) setAttentionKey(next.key);
        return true;
      }
      if (name === "return") {
        const action = selectedAttention.row.actions?.[0];
        if (action !== undefined) {
          take("message");
          void rowActions.execute(selectedAttention.entryId, action);
        }
        return true;
      }
    }
    if (
      !event.ctrl &&
      !event.meta &&
      !event.option &&
      !event.super &&
      !event.hyper &&
      name !== "return" &&
      isPrintableKey(event)
    ) {
      event.preventDefault();
      typeMessage(event);
      return true;
    }
    return false;
  });
  // The host's append-only startup failures retain their separate identities.
  const initialErrorsSeen = useRef(0);
  useEffect(() => {
    const errors = initialCommandErrors ?? [];
    for (const message of errors.slice(initialErrorsSeen.current))
      toast.show({ variant: "error", message, duration: "until-dismissed" });
    initialErrorsSeen.current = errors.length;
  }, [initialCommandErrors, toast]);
  useEffect(() => {
    if (initialCommandNotice !== undefined)
      toast.show({ variant: "info", message: initialCommandNotice });
  }, [initialCommandNotice, toast]);
  // Esc may arrive through the terminal's cancel binding; the decision gets it.
  const decisionEscape = useRef<(() => void) | undefined>(undefined);
  const escapeDecision = () => {
    const escape = decisionEscape.current;
    if (escape === undefined) return false;
    escape();
    return true;
  };
  const approvalWidth = width - 2;
  const awaitingApproval = {
    store: slash.store,
    home: homeFolder(),
    width: approvalWidth,
    noteLimit: MAX_APPROVAL_DENIAL_NOTE_LENGTH,
    onFailure: reportApprovalFailure,
  };
  useApprovalAwaiting({ ...awaitingApproval, source: mcpApprovals });
  useInteractionDialog({
    dialog,
    colors,
    slash,
    inputHandoff,
    enabled: focused,
  });
  const inset = 1;
  const draft = useRef(composer.draft);
  draft.current = composer.draft;
  const slashRef = useRef<SlashCommandController>(slash);
  slashRef.current = slash;
  const [detailsRequest, setDetailsRequest] = useState(0);
  const [groupRequest, setGroupRequest] = useState(0);
  useSessionControls({
    session,
    commands,
    account: modelSource?.account,
    resume: onResume,
    create: onNew,
    onForked,
    onTitled,
  });

  const waiting =
    sessionStatus.status === "idle"
      ? contributions.find(({ value }) => value.waiting !== null)
      : undefined;
  const hasQueued =
    timeline.queued.prompts.length > 0 ||
    sessionStatus.viewState.kind === "queued";
  const notice = slash.interactions.notice;
  useEffect(() => {
    if (notice === undefined) return;
    toast.show({
      variant: notice.tone,
      message: notice.message,
      duration: notice.tone === "error" ? "until-dismissed" : undefined,
    });
  }, [notice, toast]);
  useEffect(() => {
    if (themeControls.error)
      toast.show({
        variant: "error",
        message: themeControls.error,
        duration: "until-dismissed",
      });
  }, [themeControls.error, toast]);

  useEffect(() => {
    if (composer.admissionError !== undefined)
      toast.show({
        variant: "error",
        message:
          "Too many prompts are still awaiting admission. Try again shortly.",
        duration: "until-dismissed",
      });
  }, [composer.admissionError, toast]);
  const cancellation = useTerminalCancellation({
    dismissToast: toast.dismiss,
    commandId: sessionStatus.commandId,
    status: sessionStatus.status,
    queued: hasQueued,
    waitingLabel: waiting?.value.waiting?.cancel.label,
    interaction: rowActions.selecting
      ? "actions"
      : dialog.isOpen ||
          owner !== "message" ||
          slash.interactions.open !== undefined ||
          slash.open
        ? "prompt"
        : null,
    cancel: composer.cancel,
    stopAll,
    onCancelFailure: (cause) => {
      store.report({
        tone: "error",
        message: `Cancellation could not reach the session: ${cause instanceof Error ? cause.message : String(cause)}. Press Ctrl+C again to exit; you can resume later.`,
      });
    },
    cancelWaiting: async () => {
      if (
        !hasQueued &&
        waiting?.value.waiting !== null &&
        waiting?.value.waiting !== undefined
      ) {
        await rowActions.execute(
          waiting.entryId,
          waiting.value.waiting.cancel,
          true,
        );
        return;
      }
      await composer.cancel();
    },
    clearDraft: () => {
      if (composer.draft.length === 0) return false;
      composer.setDraft("");
      return true;
    },
    exit: onExit,
    dismissInteraction: () =>
      // Recovery reports status, rather than asking for a decision. Ctrl+C
      // keeps the normal draft/exit policy; Esc already collapses recovery.
      (!recoveryDialog.current?.isCurrent() && dialog.dismiss()) ||
      escapeDecision() ||
      ((slash.open ||
        slash.interactions.open !== undefined ||
        owner === "plan") &&
        slashRef.current.dismiss()),
  });
  // The failure stays on screen after a sign-in; the sign-in decides whether
  // its instruction can run again.
  const needsLogin =
    modelControls.signInRequired &&
    sessionStatus.viewState.kind === "error" &&
    failureNeedsLogin(sessionStatus.viewState.cause);
  const needsFolder =
    deletedFolderNotice([...timeline.settled, ...timeline.tail]) !==
      undefined ||
    (sessionStatus.viewState.kind === "error" &&
      failureNeedsFolder(sessionStatus.viewState.cause));
  const canRetry =
    !needsFolder &&
    !needsLogin &&
    (composer.failure === "failed" ||
      composer.failure === "interrupted" ||
      composer.failure === "admission");
  const canContinue =
    !needsFolder &&
    !needsLogin &&
    sessionStatus.viewState.kind === "error" &&
    composer.failure !== "admission";
  useTerminalBindings({
    serviceStatusOpen: serviceRecovery !== undefined,
    showServiceStatus: () => {
      setRecoveryCollapsed(false);
    },
    collapseServiceStatus: () => {
      if (serviceRecovery === undefined || recoveryCollapsed) return false;
      setRecoveryCollapsed(true);
      return true;
    },
    canCancel:
      sessionStatus.status !== "queued" &&
      busyStatuses.has(sessionStatus.status),
    canRetry,
    canContinue,
    commands,
    application: applicationCommands,
    cancellation,
    stopAll,
    reconnect: sessionStatus.reconnect,
    retry: () => {
      if (!canRetry) return false;
      composer.retry();
      return true;
    },
    continue: async () => {
      if (!canContinue) return false;
      await session.command({
        type: "prompt",
        delivery: "followUp",
        requestId: recoveryRequests.request.generate(),
        text: "Continue the previous task. First address the error that stopped it.",
      });
      return true;
    },
    ctrlEnter: sendNowKey === "Ctrl+Enter",
    sendNow:
      !paused &&
      owner === "message" &&
      composer.recallState.kind !== "recalling" &&
      (composer.draft.trim() !== "" ||
        (composer.images?.length ?? 0) > 0 ||
        timeline.tail.some(
          (item) => item.kind === "user_message" && item.sendNow === "newest",
        ))
        ? () => {
            // The key can share an input burst with the last typed letters.
            const text = editor.current?.plainText;
            if (text !== undefined && text !== composer.draft) {
              draft.current = text;
              composer.setDraft(text);
            }
            queueMicrotask(() => {
              sendWithPictures(() => {
                slashRef.current.submitNow();
              });
            });
          }
        : undefined,
    details: () => {
      setDetailsRequest((current) => current + 1);
    },
    toolGroup: () => {
      setGroupRequest((current) => current + 1);
    },
  });
  const maxRows = Math.max(1, Math.min(6, Math.floor(height / 3)));
  const displayedState = cancellation.pending
    ? ({ kind: "cancelling" } as const)
    : sessionStatus.viewState;
  const chips = contributions
    .flatMap(({ value }, entryOrder) =>
      value.chips.map((chip) => ({ chip, entryOrder })),
    )
    .sort((a, b) => a.chip.order - b.chip.order || a.entryOrder - b.entryOrder);
  const waitingOnAnswer =
    (allAttention.length > 0 ||
      slash.awaiting.total > 0 ||
      approvals.cards.length > 0) &&
    (displayedState.kind === "idle" ||
      displayedState.kind === "waiting_for_you");
  // A host-owned selection wins; without one, the last reply names the model.
  const footerModel = modelControls.selectedModel ?? timeline.model;
  // "● " is already exactly the shared gutter's two cells (dot, then the
  // cell every row's text column starts after), so this line already sits
  // in the same gutter as every other row without building one specially.
  // Only the host-selected model carries a thinking level; a reply's model does not.
  const footerModelIdentity =
    footerModel === undefined
      ? undefined
      : formatModelWithLevel(footerModel, modelControls.selectedReasoning);
  const sandboxLabel =
    sandboxStatus === undefined
      ? ""
      : sandboxStatus.mode === "full-access"
        ? "full access"
        : sandboxStatus.mode === "workspace"
          ? "workspace · sandboxed"
          : "read-only · sandboxed";
  // An idle watch has no heartbeat. Keep its last coherent label through the
  // recovery appearance delay while the owner classifies a brief disconnect.
  const liveStatus = useRef("connecting");
  if (sessionStatus.observation.status === "live")
    liveStatus.current = sessionStateLabel(displayedState, waitingOnAnswer);
  const footerStatus =
    updateStatus ??
    (serviceRecovery === undefined ? liveStatus.current : "reconnecting");
  const footer = footerLayout({
    width: width - 2 * inset,
    chips: sandboxLabel,
    status: `● ${footerStatus}`,
    compactStatus: `● ${footerStatus}`,
    model: footerModelIdentity,
    context:
      sessionStatus.context === undefined
        ? undefined
        : `${formatContextUsage(sessionStatus.context)} tokens`,
  });
  const footerModelText = footerModelIdentity;
  const { signInRequired, selectedAccount, modelPending } = modelControls;
  const emptyState = useMemo<EmptyConversationState>(
    () => ({
      model:
        footerModelText ?? (modelPending ? "loading…" : "No model selected"),
      account: selectedAccount,
      folder,
      signInRequired: signInRequired && !modelPending,
    }),
    [footerModelText, modelPending, selectedAccount, folder, signInRequired],
  );
  const statusTone: PaneTone = statusColors[displayedState.kind];
  const footerItems = useMemo<readonly PaneStatusItem[]>(
    () => [
      { slot: "state", order: 0, text: footer.statusText, tone: statusTone },
      { slot: "model", order: 1, text: footer.modelText, tone: "muted" },
      ...(sandboxStatus === undefined || footer.chipsText === ""
        ? []
        : [
            {
              slot: "chips",
              order: 0,
              text: footer.chipsText,
              tone: sandboxStatus.available ? "muted" : "warning",
            } satisfies PaneStatusItem,
          ]),
    ],
    [
      footer.statusText,
      footer.modelText,
      footer.chipsText,
      statusTone,
      sandboxStatus,
    ],
  );
  usePaneStatus(footerItems);
  // Said in the thread, once per window: a footer chip is easy to miss.
  const startNotice = useMemo(
    () => sandboxStartNotice(sandboxStatus),
    [sandboxStatus],
  );
  return (
    <box
      position="relative"
      backgroundColor={colors.background}
      flexDirection="column"
      height="100%"
      width="100%"
    >
      <SignInRequiredContext.Provider value={signInRequired}>
        <TerminalTranscript
          emptyState={emptyState}
          startNotice={startNotice}
          detailsRequest={detailsRequest}
          groupRequest={groupRequest}
          inputEnabled={!paused && owner !== "plan"}
          presentation={presentation}
          sessionAddress={session.address}
          terminalWidth={width}
        />
      </SignInRequiredContext.Provider>
      <box flexShrink={0}>
        <McpFormApprovals session={session} awaiting={awaitingApproval} />
        {approval === undefined ? null : (
          <ApprovalBox
            key={approval.key}
            card={approval}
            position={approvals.position}
            total={approvals.cards.length}
            colors={colors}
            surface={surface}
            width={width - 2 * inset}
            rows={height}
            hasKeys={owner === "approval"}
            paused={paused}
            onMove={store.approvals.move}
            onTake={() => {
              take("approval");
            }}
            onLeave={(back) => {
              take(back && takeover !== undefined ? "question" : "message");
            }}
            onType={typeMessage}
            escapeRef={decisionEscape}
          />
        )}
        {slash.open && !dialog.isOpen && owner === "message" ? (
          <SlashCompletionList
            slash={slash}
            colors={colors}
            maxRows={maxRows}
            width={width - 2}
          />
        ) : null}
        {takeover === undefined ? null : (
          <AwaitingDecisionBox
            key={takeover.key}
            item={takeover}
            position={slash.awaiting.position}
            total={slash.awaiting.total}
            onLater={() => {
              slash.store.awaiting.later(takeover.key);
            }}
            colors={colors}
            surface={surface}
            width={width - 2 * inset}
            rows={height}
            hasKeys={owner === "question"}
            paused={paused}
            escapeRef={owner === "question" ? decisionEscape : undefined}
            onTake={() => {
              take("question");
            }}
            onLeave={(back) => {
              take(back && approval !== undefined ? "approval" : "message");
            }}
          />
        )}
        <box
          flexDirection="row"
          backgroundColor={surface}
          paddingX={1}
          paddingY={1}
        >
          <text fg={colors.primary} width={2} flexShrink={0}>
            ›{" "}
          </text>
          <TerminalComposer
            editorRef={editor}
            focused={!paused && owner === "message"}
            takesPaste={() =>
              !paused &&
              (owner === "plan" ||
                owner === "attention" ||
                (owner === "approval" &&
                  approval?.snapshot().state.step !== "why-not"))
            }
            onPasteTaken={() => {
              take("message");
            }}
            readOnly={composer.recallState.kind === "recalling"}
            inputHandoff={inputHandoff}
            pictures={pictures}
            maxHeight={maxRows}
            colors={colors}
            onKeyDown={(event) => {
              const current = slashRef.current;
              if (
                (approval !== undefined || takeover !== undefined) &&
                event.name === "tab" &&
                event.shift &&
                !event.ctrl &&
                !event.meta
              ) {
                event.preventDefault();
                take(approval === undefined ? "question" : "approval");
                return;
              }
              if (
                !current.open &&
                event.name === "up" &&
                event.eventType === "press" &&
                !event.repeated &&
                !event.ctrl &&
                !event.meta &&
                !event.shift &&
                !event.option &&
                !event.super &&
                !event.hyper &&
                draft.current === "" &&
                (composer.images?.length ?? 0) === 0
              ) {
                event.preventDefault();
                void composer.recall();
                return;
              }
              if (
                event.name === "tab" &&
                !event.shift &&
                !event.ctrl &&
                !event.meta
              ) {
                event.preventDefault();
                if (current.open) current.complete();
                else if (!draft.current.startsWith("/"))
                  sendWithPictures(() => {
                    slashRef.current.submit("followUp");
                  });
                return;
              }
              if (
                current.open &&
                (event.name === "up" || event.name === "down")
              ) {
                event.preventDefault();
                current.move(event.name === "up" ? -1 : 1);
              }
            }}
            onChange={(value) => {
              draft.current = value;
              composer.setDraft(value);
            }}
            onSubmit={() => {
              sendWithPictures(() => {
                slashRef.current.submit("steer");
              });
            }}
            value={composer.draft}
          />
        </box>
        {composer.recallState.kind === "recalling" ? (
          <text fg={colors.foreground} attributes={2}>
            Recalling queued message…
          </text>
        ) : null}
        <PictureChips
          images={composer.images ?? []}
          pictures={pictures}
          width={width - 2 * inset}
          color={colors.foreground}
        />
        <PaneStatusLine inset={inset} />
        {footerContributions.map(({ entryId, value }) => {
          const rows =
            value.panel.length > 0
              ? value.panel
              : chips
                  .filter(
                    (chip) =>
                      contributions[chip.entryOrder]?.entryId === entryId,
                  )
                  .map(({ chip }) => chip.row);
          const ordinary = rows.filter(
            (row) =>
              !(
                inspection?.entryId === entryId && inspection.rowId === row.id
              ) &&
              !allAttention.some(
                (item) => item.entryId === entryId && item.row === row,
              ),
          );
          // A postponed or starting decision waits here; the one in the
          // composer is not also a row.
          const parked = rows.flatMap((row) => {
            const key = JSON.stringify([entryId, row.id]);
            if (!asksForDecision({ ...row }) || key === takeover?.key)
              return [];
            const place = slash.awaiting.items.findIndex(
              (item) => item.key === key,
            );
            // One line per row: the title gives way so the count and the
            // key always show, in the composer's own `1 of 3` words.
            const detail = [
              place >= 0 && slash.awaiting.total > 1
                ? `${String(place + 1)} of ${String(slash.awaiting.total)}`
                : undefined,
              "Alt+↑ answer",
            ]
              .filter(Boolean)
              .join(" · ");
            return [
              {
                ...row,
                title: fitFooterCaption(
                  terminalText(row.title),
                  Math.max(
                    1,
                    width -
                      2 * inset -
                      sigilGutterTotalWidth -
                      terminalCellWidth(detail) -
                      3,
                  ),
                ),
                detail,
              },
            ];
          });
          // An extension's retained-event notice and null-anchor rows join
          // its own footer entry; one with no panel or chip row here keeps
          // none of this, rather than growing a block just to show it.
          const omittedHere = placed.omitted.find(
            (entry) => entry.entryId === entryId,
          );
          const footerExtras =
            rows.length === 0
              ? []
              : [
                  ...(omittedHere === undefined
                    ? []
                    : [
                        {
                          id: `omitted:${entryId}`,
                          title: `${String(omittedHere.count)} earlier change${omittedHere.count === 1 ? "" : "s"} omitted`,
                          tone: "muted" as const,
                        },
                      ]),
                  ...placed.unanchored
                    .filter((entry) => entry.entryId === entryId)
                    .flatMap(({ cell }) =>
                      cell.rows.map((row) => ({
                        ...row,
                        id: `unanchored:${cell.id}:${row.id}`,
                      })),
                    ),
                ];
          const selected =
            selectedAttention?.entryId === entryId
              ? selectedAttention.row
              : undefined;
          const attention =
            selected === undefined
              ? []
              : [
                  {
                    ...selected,
                    title: `${attentionRows.length > 1 ? `${String(attentionIndex + 1)}/${String(attentionRows.length)} · ` : ""}${selected.title}`,
                    detail: [
                      selected.detail,
                      showingAttention
                        ? `Enter ${selected.actions?.[0]?.label.toLowerCase() ?? "select"}${attentionRows.length > 1 ? " · ↑/↓ cycle" : ""} · Esc back to draft`
                        : `Alt+↑ ${selected.actions?.[0]?.label.toLowerCase() ?? "select"}`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  },
                ];
          return ordinary.length === 0 &&
            attention.length === 0 &&
            parked.length === 0 &&
            footerExtras.length === 0 ? null : (
            <TerminalClientRows
              key={entryId}
              id={`client-panel:${JSON.stringify([panelInstanceId, entryId])}`}
              rows={[...ordinary, ...footerExtras, ...attention, ...parked]}
              presentation={presentation}
              compactWidth={width - 2 * inset}
              expandedRowId={selected?.id}
              focusedRowId={showingAttention ? selected?.id : undefined}
              onOpen={
                onOpen === undefined
                  ? undefined
                  : (target) => {
                      void Promise.resolve(onOpen(target)).catch(
                        (cause: unknown) => {
                          reportFailure("client-row-open", cause);
                        },
                      );
                    }
              }
            />
          );
        })}
        {inspectedRow?.inspection === undefined ? null : (
          <box
            flexDirection="column"
            flexShrink={1}
            height={inspectionBodyHeight + 1}
            onMouseDown={() => {
              take("plan");
            }}
          >
            <box
              flexDirection="row"
              justifyContent="space-between"
              marginX={inset}
              height={1}
            >
              <text fg={colors.foreground} wrapMode="none">
                {fitFooterCaption(
                  terminalText(inspectionHeader),
                  Math.max(0, width - 4 - terminalCellWidth(inspectionHints)),
                )}
              </text>
              <text fg={colors.foreground} attributes={2} wrapMode="none">
                {inspectionHints}
              </text>
            </box>
            <scrollbox
              ref={inspectionScroll}
              height={inspectionBodyHeight}
              flexShrink={0}
              contentOptions={{ minHeight: 0, flexGrow: 0 }}
              scrollX={false}
              horizontalScrollbarOptions={{ visible: false }}
              scrollbarOptions={{ showArrows: false }}
            >
              <TerminalClientRows
                rows={inspectedRow.inspection.rows}
                presentation={presentation}
              />
            </scrollbox>
          </box>
        )}
        {serviceRecovery !== undefined && recoveryCollapsed ? (
          <FooterNotice color={colors.warning} inset={inset} oneLine>
            {serviceRecovery.phase === "incompatible"
              ? `${serviceRecovery.message} · Ctrl+B shows details`
              : serviceRecovery.phase === "stuck" &&
                  serviceRecovery.alive === false
                ? "The service stopped · Ctrl+B for recovery"
                : serviceRecovery.phase === "stuck" &&
                    serviceRecovery.alive === true
                  ? `Service busy (no reply for ${String(serviceRecovery.seconds)}s) · Ctrl+B shows details`
                  : "Reconnecting to the service... · Ctrl+B shows details"}
          </FooterNotice>
        ) : null}
      </box>
    </box>
  );
}
