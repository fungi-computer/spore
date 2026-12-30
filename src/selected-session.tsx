import { runningVersion } from "./update-notifications.js";
import { createUpdateLifecycle } from "./update-lifecycle.js";
import { readInstalledLocalClientBuildId } from "@fungi.computer/truffle/service";
import { createAppPaneService } from "./app-pane-service.js";
import { localManagementCommands } from "./local-management-commands.js";
import { teamSlashCommand } from "./team-command.js";
import { manageLocalExecRules } from "@fungi.computer/truffle/rules";
import { localExtensions } from "@fungi.computer/truffle/extensions";
import { homedir } from "node:os";
import {
  capturePrivateLocalConfigRoot,
  resolveDefaultCredentialPath,
} from "@fungi.computer/truffle";
import {
  createParakeetInteractions,
  sessionQueryOptions,
  type ModelAccountContext,
  type ParakeetInteractions,
  type ReloadSource,
} from "@fungi.computer/parakeet/headless";
import {
  LocalStoreSchemaError,
  LocalServiceUpdated,
  type PrivateLocalServiceManager,
} from "@fungi.computer/truffle/service";
import type { WhistleRuntime } from "@fungi.computer/whistle";
import type { createRoot } from "@opentui/react";
import type { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import { asCliFailure, combinedCliFailure } from "./cli-failure.js";
import { reportFailure } from "./button/log-event.js";
import type { PaneOpenPlacement } from "./shell/registry.js";
import {
  installTuiUpdateLifecycle,
  checkpointTuiUpdateDrafts,
} from "./frame-renderer.js";
import { runTuiEffect } from "./effect-boundary.js";
import type { prepareClientExtensions } from "./client-extensions.js";
import {
  selectTuiSession,
  sessionCreateRequests,
  type TuiSessionMount,
  type TuiSessionPickerRenderer,
} from "./session-navigation.js";
import type { TerminalApplication } from "./terminal-application.js";
import { displayFolder, type LandingRenderer } from "./landing.js";
import type {
  InstalledUpdateRestart,
  UpdateRestartSession,
} from "./update-restart.js";
import type {
  ThemeFrameProps,
  TuiCliOptions,
  TuiFrameControls,
} from "./tui-cli-contract.js";

export type SelectedSessionDependencies = Readonly<{
  checkpointDrafts: typeof checkpointTuiUpdateDrafts;
  /** Release clients restart only through the person's toast action. */
  automaticInstalledRestart?: boolean | undefined;
  checkInstalledUpdate?:
    | ((
        sessions: readonly UpdateRestartSession[],
        signal?: AbortSignal,
      ) => Promise<InstalledUpdateRestart | undefined>)
    | undefined;
  discoverSessions?: PrivateLocalServiceManager["discover"] | undefined;
  prepareClientExtensions: typeof prepareClientExtensions;
  render: (
    root: ReturnType<typeof createRoot>,
    queryClient: QueryClient,
    session: TuiSessionMount["session"],
    commands: WhistleRuntime,
    onExit: () => void,
    theme: ThemeFrameProps,
    controls: TuiFrameControls,
  ) => void;
  renderPicker: TuiSessionPickerRenderer;
  renderLanding: LandingRenderer;
  renderConnecting: (root: ReturnType<typeof createRoot>) => void;
  renderRecovery: (
    root: ReturnType<typeof createRoot>,
    error: Error,
    retry: () => void,
    exit: () => void,
  ) => void;
  /** The one message a running window shows once the service speaks another protocol. */
  renderServiceUpdated: (
    root: ReturnType<typeof createRoot>,
    message: string,
    exit: () => void,
  ) => void;
}>;

export type SelectedSessionApplication = Readonly<{
  account: ModelAccountContext;
  commands: WhistleRuntime;
  queryClient: QueryClient;
  root: ReturnType<typeof createRoot>;
  serviceManager: PrivateLocalServiceManager;
  terminal: TerminalApplication;
  theme: () => ThemeFrameProps;
  onDiagnostic: (cause: Error) => void;
}>;

/** `--extension` clients load once per application; nothing unloads them. */
const clientExtensionReload: ReloadSource = {
  name: "client extensions",
  effect: "unsupported",
  reason: "loaded once at startup; replacing one needs an unload lifecycle",
};

/**
 * What the Local host already re-reads at the start of every turn (its
 * instruction source and skill catalog) and what it fixes at service start.
 */
const localReload: readonly ReloadSource[] = [
  { name: "AGENTS.md instructions", effect: "next_turn" },
  { name: "skills", effect: "next_turn" },
  {
    name: "Session extensions",
    effect: "unsupported",
    reason:
      "fixed when the Local service starts; replacing one needs an unload lifecycle",
  },
  clientExtensionReload,
];

type Selection = {
  host: TuiSessionMount;
  scope: Scope.Closeable;
  interactionStore: ParakeetInteractions;
};

/** Keep the selected client usable until its replacement has actually opened. */
export async function runSessionApplication(
  options: TuiCliOptions,
  dependencies: SelectedSessionDependencies,
  application: SelectedSessionApplication,
  home = homedir(),
): Promise<Pick<TuiSessionMount, "databasePath" | "sessionId"> | undefined> {
  const credentialPath = resolveDefaultCredentialPath(home);
  const { terminal, root, commands, queryClient, serviceManager, theme } =
    application;
  const scope = await runTuiEffect(Scope.make());
  const appPanes = createAppPaneService(credentialPath);
  let notice: string | undefined;
  const extensionFailures: string[] = [];
  let current: Selection | undefined;
  const selections = new Set<Selection>();
  let selectedOnce = false;
  let exitedSession:
    Pick<TuiSessionMount, "databasePath" | "sessionId"> | undefined;
  const extensions = await runTuiEffect(
    dependencies
      .prepareClientExtensions({
        invocationRoot: options.invocationRoot,
        entries: options.extensions ?? [],
        clients: options.clients,
        questionExtensionId: options.questionExtensionId,
        queryClient,
        onError: (cause) => {
          application.onDiagnostic(cause);
          if (terminal.destroyed()) return;
          const message = `Client extension: ${cause.message}`;
          if (selections.size === 0) extensionFailures.push(message);
          else
            for (const selection of selections)
              selection.interactionStore.report({ tone: "error", message });
        },
      })
      .pipe(Scope.provide(scope)),
  );
  const clients = await runTuiEffect(extensions.entries);
  let pending: Promise<void> | undefined;
  let pendingCreateRequestId: string | undefined;
  let failure: Error | undefined;
  const completed = Promise.withResolvers<undefined>();
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  const hasPendingSelection = () => pending !== undefined;
  const observationsLive = () =>
    selections.size > 0 &&
    [...selections].every(
      ({ host }) =>
        queryClient.getQueryData(sessionQueryOptions(host.session).queryKey)
          ?.observation === "live",
    );
  const observedIdle = () =>
    selections.size > 0 &&
    !hasPendingSelection() &&
    [...selections].every(({ host }) => {
      const projection = queryClient.getQueryData(
        sessionQueryOptions(host.session).queryKey,
      );
      return (
        projection?.observation === "live" &&
        projection.snapshot?.activity.queue.state === "idle"
      );
    });
  const lifecycle = createUpdateLifecycle(
    () => current === undefined || observedIdle(),
  );
  installTuiUpdateLifecycle(root, lifecycle);
  dependencies.renderConnecting(root);
  let stopObserving: (() => void) | undefined;
  const observeUpdate = () => {
    if (observationsLive()) {
      lifecycle.send({ type: "observationLive" });
      const state = lifecycle.read();
      if (state.kind !== "waitingForIdle" && state.kind !== "externalReplace") {
        stopObserving?.();
        stopObserving = undefined;
      }
    }
  };
  const stopLifecycle = lifecycle.subscribe(() => {
    const state = lifecycle.read();

    if (state.kind === "waitingForIdle" || state.kind === "externalReplace") {
      stopObserving ??= queryClient.getQueryCache().subscribe(observeUpdate);
      return;
    }
    if (state.loss === undefined) {
      stopObserving?.();
      stopObserving = undefined;
    }
    if (state.kind === "serviceUpdated") {
      terminal.inputHandoff?.pause();
      dependencies.renderServiceUpdated(root, state.message, terminal.exit);
      return;
    }
    if (state.kind !== "checking" || state.probe.kind !== "pending") return;
    lifecycle.send({ type: "probeStarted" });
    const running = lifecycle.read();
    if (running.kind !== "checking") return;
    const probeToken = running.probe;
    const ownsProbe = () => {
      const current = lifecycle.read();
      return current.kind === "checking" && current.probe === probeToken;
    };
    void (async () => {
      const selected = current;
      const ordered = [...selections].sort((a, b) =>
        a === selected ? -1 : b === selected ? 1 : 0,
      );
      if (
        selected === undefined ||
        hasPendingSelection() ||
        dependencies.checkInstalledUpdate === undefined
      )
        throw new Error(
          "Restart is unavailable in this window. Your current draft has not been changed.",
        );
      const update = await dependencies.checkInstalledUpdate(
        ordered.map(({ host }) => ({
          invocationRoot: options.invocationRoot,
          sessionId: host.sessionId,
        })),
        terminal.signal,
      );
      if (!ownsProbe() || terminal.destroyed()) return;
      if (
        current !== selected ||
        hasPendingSelection() ||
        ordered.length !== selections.size ||
        ordered.some((selection) => !selections.has(selection))
      )
        throw new Error(
          "The selected conversations changed while restarting. Try again.",
        );
      if (update?.kind === "waiting") {
        lifecycle.send({ type: "probeBusy" });
        return;
      }
      if (update?.kind === "changed") {
        lifecycle.send({ type: "probeChanged" });
        return;
      }
      if (update === undefined) {
        lifecycle.send({ type: "probeCurrent" });
        return;
      }
      if (observationsLive() && !observedIdle()) {
        lifecycle.send({ type: "probeBusy" });
        return;
      }
      try {
        dependencies.checkpointDrafts(
          root,
          ordered.map(({ host }) => host.session.address),
        );
      } catch (cause) {
        lifecycle.send({
          type: "checkpointFailed",
          cause: asCliFailure(cause, "Could not save drafts").message,
        });
        return;
      }
      // The synchronous checkpoint is the final barrier before handoff.
      lifecycle.send({ type: "probeIdle", update });
      terminal.setQuitGuard(undefined);
      terminal.exit();
    })().catch((cause: unknown) => {
      if (ownsProbe() && !terminal.destroyed())
        lifecycle.send({
          type: "probeFailed",
          cause: asCliFailure(cause, "Installed update restart check failed")
            .message,
        });
    });
  });
  const checkInstalledClient = (): Promise<boolean> => {
    if (
      dependencies.automaticInstalledRestart === false ||
      terminal.destroyed() ||
      current === undefined ||
      hasPendingSelection() ||
      dependencies.checkInstalledUpdate === undefined
    )
      return Promise.resolve(false);
    lifecycle.send({
      type: "automaticCheckRequested",
      version: runningVersion,
    });
    return Promise.resolve(lifecycle.read().kind === "handingOff");
  };
  const scheduleInstalledCheck = () => {
    if (
      dependencies.automaticInstalledRestart === false ||
      dependencies.checkInstalledUpdate === undefined ||
      terminal.destroyed()
    )
      return;
    updateTimer = setTimeout(() => {
      void checkInstalledClient()
        .catch((cause: unknown) => {
          application.onDiagnostic(
            asCliFailure(cause, "Installed update restart check failed"),
          );
        })
        .finally(scheduleInstalledCheck);
    }, 1_000);
  };
  terminal.setExitHandler(() => {
    exitedSession = current?.host;
    if (lifecycle.read().kind === "handingOff") {
      // Do not release Session attachments while the old renderer is visible.
      // The CLI still collects close failures from this same close Promise.
      const closed = () => {
        completed.resolve(undefined);
      };
      void terminal.close().then(closed, closed);
    } else completed.resolve(undefined);
  });
  /** A newer client replaced the service with another protocol: only a restart reconnects. */
  const showServiceUpdated = (updated: LocalServiceUpdated) => {
    lifecycle.send({ type: "serviceUpdated", message: updated.message });
  };
  const closeScope = (owned: Scope.Closeable) =>
    runTuiEffect(Scope.close(owned, Exit.void));

  const select = (selectionOptions: TuiCliOptions) =>
    selectTuiSession({
      options: selectionOptions,
      serviceManager,
      discoverSessions: dependencies.discoverSessions,
      renderPicker: (...args) => {
        terminal.inputHandoff?.pause();
        dependencies.renderPicker(...args);
      },
      renderLanding: (...args) => {
        terminal.inputHandoff?.pause();
        const [
          landingRoot,
          sessions,
          folder,
          choose,
          landingTheme,
          agents,
          landingNotice,
        ] = args;
        dependencies.renderLanding(
          landingRoot,
          sessions,
          folder,
          (choice) => {
            if (choice?.kind === "new") {
              terminal.inputHandoff?.capture(choice.draft, choice.paste);
            }
            choose(choice);
          },
          landingTheme,
          agents,
          landingNotice,
        );
      },
      root,
      theme: theme(),
      signal: terminal.signal,
      destroyed: terminal.destroyed,
      onNotice: (message) => {
        notice = message;
      },
    });

  const acquireSelection = async (
    open: () => Promise<TuiSessionMount | undefined>,
    owned: Scope.Closeable,
    signal: AbortSignal,
  ): Promise<Selection | undefined> => {
    // Acquisition retains ownership until its finalizer is registered, including
    // a late connection returned after the terminal's signal was cancelled.
    const host = await runTuiEffect(
      Effect.acquireRelease(
        Effect.tryPromise({
          try: open,
          catch: (cause) => asCliFailure(cause, "Session selection failed"),
        }),
        (value) =>
          Effect.tryPromise({
            try: () => value?.close() ?? Promise.resolve(),
            catch: (cause) =>
              asCliFailure(cause, "Selected client close failed"),
          }).pipe(Effect.orDie),
      ).pipe(Scope.provide(owned)),
    );
    if (host === undefined || terminal.destroyed() || signal.aborted)
      return undefined;
    if (selections.size === 0) terminal.inputHandoff?.capture();
    const interactionStore = await runTuiEffect(
      Effect.acquireRelease(Effect.sync(createParakeetInteractions), (store) =>
        Effect.sync(store.close),
      ).pipe(Scope.provide(owned)),
    );
    return { host, scope: owned, interactionStore };
  };

  const navigate = (
    open: () => Promise<TuiSessionMount | undefined>,
    replacePaneId?: string,
    openPlacement?: PaneOpenPlacement,
  ): Promise<void> => {
    if (pending !== undefined || terminal.destroyed())
      return Promise.reject(
        new Error("Another Local transition is already pending"),
      );
    pending = (async () => {
      const nextScope = await runTuiEffect(Scope.fork(scope, "sequential"));
      let retained = false;
      let selectionFailure: Error | undefined;
      try {
        const next = await acquireSelection(open, nextScope, terminal.signal);
        if (next === undefined) return;
        const { host, interactionStore } = next;
        const existing = [...selections].find(
          (selection) =>
            selection.host.agentId === host.agentId &&
            selection.host.sessionId === host.sessionId,
        );
        if (existing !== undefined) {
          current = existing;
          render(existing, replacePaneId, openPlacement);
          return;
        }
        const previous = current;
        current = next;
        selections.add(next);
        selectedOnce = true;
        try {
          render(next, replacePaneId, openPlacement);
        } catch (cause) {
          current = previous;
          selections.delete(next);
          throw cause;
        }
        retained = true;
        // Each optional attachment is a child of the selected scope.
        if (!terminal.destroyed())
          await runTuiEffect(
            extensions
              .attach(host.session, interactionStore)
              .pipe(Scope.provide(nextScope)),
          );
      } catch (cause) {
        // The window's one answer to a replaced protocol, not a selection error.
        if (cause instanceof LocalServiceUpdated) {
          if (!terminal.destroyed()) showServiceUpdated(cause);
          return;
        }
        selectionFailure = asCliFailure(cause, "Session selection failed");
        throw selectionFailure;
      } finally {
        if (!retained)
          await closeScope(nextScope).catch((cause: unknown) => {
            throw combinedCliFailure(selectionFailure, [
              asCliFailure(cause, "Candidate client cleanup failed"),
            ]);
          });
      }
    })().finally(() => {
      pending = undefined;
    });
    // Observe callback rejection immediately; the invoking command still receives it.
    void pending.catch((cause: unknown) => {
      reportFailure("session-selection-callback", cause);
    });
    return pending;
  };

  /** A fresh Session of the Agent at `databasePath`, in `paneId` or a new pane. */
  const createIn = async (
    databasePath: string,
    paneId?: string,
    openPlacement?: PaneOpenPlacement,
  ) => {
    const requestId = (pendingCreateRequestId ??=
      sessionCreateRequests.request.generate());
    await navigate(
      () =>
        serviceManager.createSession(
          {
            invocationRoot: options.invocationRoot,
            databasePath,
            requestId,
          },
          { signal: terminal.signal },
        ),
      paneId,
      openPlacement,
    );
    pendingCreateRequestId = undefined;
  };
  /** The workspace Open action outlives any one pane: start from a live one. */
  const openConversation = async (placement?: PaneOpenPlacement) => {
    if (terminal.destroyed()) return;
    const owner = current ?? [...selections].at(-1);
    if (owner === undefined)
      throw new Error("No conversation is open to start from");
    await createIn(owner.host.databasePath, undefined, placement);
  };

  const controlsFor = (selection: Selection): TuiFrameControls => {
    const { host } = selection;
    const ownsView = () => !terminal.destroyed() && selections.has(selection);
    /** A fresh Session of this Agent, in the pane `paneId`. */
    const createConversation = async (paneId: string) => {
      if (!ownsView()) return;
      await createIn(host.databasePath, paneId);
    };
    return {
      folder: displayFolder(options.invocationRoot),
      onStopAll: async () => {
        if (!ownsView()) throw new Error("The selected Agent changed.");
        return host.stopAll();
      },
      acquireSession: acquireTarget,
      apps: appPanes.apps,
      paneKinds: options.paneKinds,
      commandHost: terminal.commandHost,
      setQuitGuard: terminal.setQuitGuard,
      target: {
        kind: "conversation",
        agentId: host.agentId,
        sessionId: host.sessionId,
      },
      onClose: async () => {
        if (!selections.delete(selection)) return;
        if (current === selection) current = undefined;
        await closeScope(selection.scope);
      },
      openConversation,
      chooseConversation: (placement) =>
        navigate(
          () =>
            select({
              ...options,
              // The launch flag was applied already; navigation uses saved modes.
              mode: undefined,
              sessionId: undefined,
              databasePath: undefined,
              resume: true,
              last: false,
            }),
          undefined,
          placement,
        ),
      interactionStore: selection.interactionStore,
      clients,
      inputHandoff: terminal.inputHandoff,
      initialCommandErrors: [
        options.initialCommandError,
        ...extensionFailures,
      ].filter((message) => message !== undefined),
      initialCommandNotice: notice,
      sessionTitle: async (signal) =>
        (
          await (dependencies.discoverSessions ?? serviceManager.discover)(
            options.invocationRoot,
            { signal },
          )
        ).sessions.find((item) => item.sessionId === host.sessionId)?.title,
      modelSource: {
        account: application.account,
        identity: host.session.address,
        models: (signal) => serviceManager.models({ signal }),
        effectiveModel: (signal) => host.effectiveModel({ signal }),
        modelPreference: host.session.modelPreference,
      },
      sandboxSource: {
        identity: JSON.stringify([host.agentId, host.sessionId]),
        read: async (signal) => ({
          ...(await host.sandboxStatus({ signal })),
          otherPathKept: host.otherPathKept === true,
        }),
        setMode: async (mode, signal) => {
          if (!ownsView()) throw new Error("The selected Agent changed.");
          signal.throwIfAborted();
          // The ordinary human selection API persists/admit-checks mode at its
          // existing Local owner. Retire only this temporary observation lease.
          const temporary = await serviceManager.connect(
            {
              invocationRoot: options.invocationRoot,
              databasePath: host.databasePath,
              sessionId: host.sessionId,
              mode,
            },
            { signal },
          );
          await temporary.close();
        },
        rules: {
          list: (signal) =>
            Promise.resolve().then(() => {
              signal.throwIfAborted();
              return manageLocalExecRules(options.invocationRoot, home, "list");
            }),
          remove: (prefix, signal) =>
            Promise.resolve().then(() => {
              if (!ownsView()) throw new Error("The selected Agent changed.");
              signal.throwIfAborted();
              return manageLocalExecRules(
                options.invocationRoot,
                home,
                "remove",
                prefix,
              );
            }),
        },
      },
      reloadSources: localReload,
      onResume: async (paneId) => {
        if (!ownsView()) return;
        await navigate(
          () =>
            select({
              ...options,
              mode: undefined,
              databasePath: undefined,
              sessionId: undefined,
              resume: true,
              last: false,
            }),
          paneId,
        );
      },
      onNew: (paneId) => createConversation(paneId),
      onForked: async (sessionId: string, paneId: string) => {
        if (!ownsView()) return;
        await navigate(
          () =>
            select({
              ...options,
              mode: undefined,
              databasePath: host.databasePath,
              sessionId,
            }),
          paneId,
        );
      },
      onRebindService: (signal, restart) => host.rebind({ signal, restart }),
      onObservationUnavailable: async () => {
        if (!ownsView() || lifecycle.read().loss?.kind === "checking")
          return !ownsView();
        const initial = lifecycle.read();
        if (initial.loss === undefined)
          lifecycle.send({ type: "lossCheckRequested", now: Date.now() });
        try {
          if (await checkInstalledClient()) return true;
          const launcher = process.env.FUNGI_LAUNCHER;
          if (
            initial.loss === undefined &&
            launcher !== undefined &&
            process.env.FUNGI_BUNDLED_BUILD_ID !== undefined
          ) {
            const build = await readInstalledLocalClientBuildId(launcher);
            stopObserving ??= queryClient
              .getQueryCache()
              .subscribe(observeUpdate);
            lifecycle.send({
              type: "observationLost",
              installedBuildChanged:
                build !== undefined &&
                build !== process.env.FUNGI_BUNDLED_BUILD_ID,
              now: Date.now(),
              version: runningVersion,
            });
          }
          // Throws LocalServiceUpdated once a newer client's service speaks
          // another protocol; otherwise the ordinary reconnect follows.
          await serviceManager.status();
          return !ownsView();
        } catch (cause) {
          if (cause instanceof LocalServiceUpdated) {
            if (ownsView()) showServiceUpdated(cause);
            return true;
          }
          application.onDiagnostic(
            asCliFailure(cause, "Service protocol check failed"),
          );
          return false;
        } finally {
          if (lifecycle.read().loss?.kind === "checking")
            lifecycle.send({
              type: "observationLost",
              installedBuildChanged: false,
              now: Date.now(),
              version: runningVersion,
            });
        }
      },
    };
  };

  const contextFor = (
    selection: Selection,
  ): import("./button/index.js").PaneSessionContext => {
    const controls = controlsFor(selection);
    const settings = theme();
    return {
      agentName: "Shiitake",
      folder: controls.folder,
      clients: controls.clients,
      interactions: controls.interactionStore,
      models: controls.modelSource,
      sandbox: controls.sandboxSource,
      stopAll: controls.onStopAll,
      sessionTitle: controls.sessionTitle,
      reload: controls.reloadSources,
      observationUnavailable: controls.onObservationUnavailable,
      rebindService: controls.onRebindService,
      themeName: settings.initialTheme,
      saveTheme: settings.onThemeConfirm,
      themeError: settings.themeError,
      initialErrors: controls.initialCommandErrors,
      initialNotice: controls.initialCommandNotice,
      resume: controls.onResume,
      create: controls.onNew,
      forked: controls.onForked,
      inputHandoff: controls.inputHandoff,
    };
  };

  const acquireTarget: NonNullable<
    import("./frame.js").TuiFrameProps["acquireSession"]
  > = async (target, signal) => {
    if (
      target.sessionId !== null &&
      ![...selections].some(
        (selection) => selection.host.agentId === target.agentId,
      )
    ) {
      const discovery = await (
        dependencies.discoverSessions ?? serviceManager.discover
      )(options.invocationRoot, { signal });
      if (
        !discovery.sessions.some((item) => item.sessionId === target.sessionId)
      ) {
        const remote = await appPanes.openSession(
          { agentId: target.agentId, sessionId: target.sessionId },
          signal,
        );
        return {
          session: remote.session,
          close: remote.close,
          context: {
            themeName: theme().initialTheme,
            themeError: theme().themeError,
            saveTheme: theme().onThemeConfirm,
            reload: [clientExtensionReload],
            clients,
            interactions: createParakeetInteractions(),
          },
        };
      }
    }
    const owned = await runTuiEffect(Scope.fork(scope, "sequential"));
    let retained = false;
    let candidate: Selection | undefined;
    let acquisitionFailure: Error | undefined;
    try {
      const owner = [...selections].find(
        (selection) => selection.host.agentId === target.agentId,
      );
      const open = async (): Promise<TuiSessionMount> => {
        if (owner !== undefined) {
          if (target.sessionId === null)
            return serviceManager.createSession(
              {
                invocationRoot: options.invocationRoot,
                databasePath: owner.host.databasePath,
                requestId: target.createRequestId,
              },
              { signal },
            );
          return serviceManager.connect(
            {
              invocationRoot: options.invocationRoot,
              databasePath: owner.host.databasePath,
              sessionId: target.sessionId,
            },
            { signal },
          );
        }
        const discovery = await (
          dependencies.discoverSessions ?? serviceManager.discover
        )(options.invocationRoot, { signal });
        const choice = discovery.sessions.find(
          (item) => item.sessionId === target.sessionId,
        );
        if (choice === undefined)
          throw new Error("That Session is not available through Local");
        return choice.resume({ signal });
      };
      const selected = await acquireSelection(open, owned, signal);
      if (selected === undefined)
        throw new Error("Pane Session acquisition was cancelled");
      if (selected.host.agentId !== target.agentId)
        throw new Error("Local returned a different Agent for this Session");
      if (
        target.sessionId !== null &&
        selected.host.sessionId !== target.sessionId
      )
        throw new Error("Local returned a different Session");
      candidate = selected;
      selections.add(selected);
      await runTuiEffect(
        extensions
          .attach(selected.host.session, selected.interactionStore)
          .pipe(Scope.provide(owned)),
      );
      const context = contextFor(selected);
      const close = controlsFor(selected).onClose;
      retained = true;
      return { session: selected.host.session, context, close };
    } catch (cause) {
      acquisitionFailure = asCliFailure(
        cause,
        "Pane Session acquisition failed",
      );
      throw acquisitionFailure;
    } finally {
      if (!retained) {
        if (candidate !== undefined) selections.delete(candidate);
        await closeScope(owned).catch((cause: unknown) => {
          throw combinedCliFailure(acquisitionFailure, [
            asCliFailure(cause, "Pane Session cleanup failed"),
          ]);
        });
      }
    }
  };

  const render = (
    selection: Selection,
    replacePaneId?: string,
    openPlacement?: PaneOpenPlacement,
  ) => {
    dependencies.render(
      root,
      queryClient,
      selection.host.session,
      commands,
      terminal.exit,
      theme(),
      { ...controlsFor(selection), replacePaneId, openPlacement },
    );
    extensionFailures.length = 0;
  };

  const management = commands.contribute({
    sourceId: "local-management",
    namespace: "local",
    commands: [
      ...localManagementCommands(options.invocationRoot, serviceManager, () =>
        localExtensions({ home }),
      ),
      teamSlashCommand(
        options.invocationRoot,
        serviceManager,
        capturePrivateLocalConfigRoot(home),
      ),
    ],
  });
  try {
    let selectionOptions = options;
    while (!terminal.destroyed()) {
      try {
        dependencies.renderConnecting(root);
        await navigate(() => select(selectionOptions));
        break;
      } catch (cause) {
        reportFailure("session-connect-recovery", cause);
        if (terminal.destroyed()) break;
        terminal.inputHandoff?.pause();
        const retry = await new Promise<boolean>((resolve, reject) => {
          const finish = (again: boolean) => {
            terminal.signal.removeEventListener("abort", cancelled);
            resolve(again);
          };
          const cancelled = () => {
            finish(false);
          };
          terminal.signal.addEventListener("abort", cancelled, { once: true });
          try {
            dependencies.renderRecovery(
              root,
              asCliFailure(cause, "Connection unavailable"),
              () => {
                if (cause instanceof LocalStoreSchemaError)
                  selectionOptions = {
                    ...options,
                    databasePath: undefined,
                    sessionId: undefined,
                    sessionChoice: undefined,
                    connect: undefined,
                    resume: false,
                    last: false,
                    entry: "new",
                  };
                finish(true);
              },
              terminal.exit,
            );
          } catch (renderFailure) {
            terminal.signal.removeEventListener("abort", cancelled);
            reject(
              asCliFailure(renderFailure, "Connection recovery display failed"),
            );
          }
        });
        if (!retry) break;
        terminal.inputHandoff?.capture();
      }
    }
    const hasSelected = () => selectedOnce;
    const showsServiceUpdated = () =>
      lifecycle.read().kind === "serviceUpdated";
    // The restart message stays up until the person exits.
    if (!hasSelected() && !showsServiceUpdated()) terminal.exit();
    scheduleInstalledCheck();
    if (!terminal.destroyed()) await completed.promise;
  } catch (cause) {
    if (!terminal.destroyed())
      failure = asCliFailure(cause, "Local TUI failed");
  } finally {
    stopObserving?.();
    stopLifecycle();
    lifecycle.dispose();
    management.dispose();
    if (updateTimer !== undefined) clearTimeout(updateTimer);
    // Restore the terminal independently of remote/client cleanup completion.
    terminal.exit();
    terminal.setExitHandler(undefined);
  }
  const cleanup: Error[] = [];
  try {
    await pending;
  } catch (cause) {
    if (!terminal.signal.aborted)
      cleanup.push(asCliFailure(cause, "Session transition failed"));
  }
  try {
    await closeScope(scope);
  } catch (cause) {
    cleanup.push(asCliFailure(cause, "Selected client cleanup failed"));
  }
  if (failure !== undefined || cleanup.length > 0)
    throw combinedCliFailure(failure, cleanup);
  return exitedSession;
}
