import { basename, dirname } from "node:path";
import { realpath } from "node:fs/promises";
import { readInstalledLocalClientBuildId } from "@fungi.computer/truffle/service";
import { z } from "zod";
import type { ParakeetDraftCheckpoint } from "@fungi.computer/parakeet/headless";

export type UpdateRestartSession = Readonly<{
  invocationRoot: string;
  sessionId: string;
}>;
export type InstalledUpdateRestart =
  | Readonly<{ kind: "waiting" }>
  | Readonly<{ kind: "changed" }>
  | Readonly<{
      kind: "restart";
      launcher: string;
      session: UpdateRestartSession;
    }>;
const refusalSchema = z.object({
  error: z.object({ code: z.literal("local_service_updated") }),
});
const statusSchema = z.object({
  schemaVersion: z.literal(2),
  sessionId: z.string().min(1),
  activity: z.object({
    // The installed build may be newer: any state but idle means wait.
    queue: z.object({ state: z.string() }),
  }),
});

/** Ask the installed build about activity; the old client cannot connect to its service. */
export async function installedUpdateRestart(
  link: string,
  runningLauncher: string,
  sessions: readonly UpdateRestartSession[],
  runningBuildId = process.env.FUNGI_BUNDLED_BUILD_ID,
  signal?: AbortSignal,
): Promise<InstalledUpdateRestart | undefined> {
  const launcher = await realpath(link);
  if (sessions.length === 0) return undefined;
  // npm replaces the bundle in place; its launcher's path stays unchanged.
  const buildId =
    launcher === runningLauncher &&
    runningBuildId !== undefined &&
    basename(launcher) === "fungi.cjs" &&
    basename(dirname(launcher)) === "dist"
      ? await readInstalledLocalClientBuildId(launcher)
      : undefined;
  if (
    launcher === runningLauncher &&
    (buildId === undefined || buildId === runningBuildId)
  )
    return undefined;
  const globalProbe = Bun.spawn([launcher, "--internal-update-status"], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  const abortGlobal = () => {
    globalProbe.kill();
  };
  signal?.addEventListener("abort", abortGlobal, { once: true });
  const [globalCode, globalOut, globalError] = await Promise.all([
    globalProbe.exited,
    new Response(globalProbe.stdout).text(),
    new Response(globalProbe.stderr).text(),
  ]).finally(() => signal?.removeEventListener("abort", abortGlobal));
  signal?.throwIfAborted();
  const globalMessage = globalError.trim().split("\n")[0];
  if (globalCode !== 0)
    throw new Error(
      globalMessage === undefined || globalMessage.length === 0
        ? "Fungi could not confirm that every Session is idle. The service was left running."
        : globalMessage,
    );
  if (
    z.object({ kind: z.enum(["idle", "busy"]) }).parse(JSON.parse(globalOut))
      .kind === "busy"
  )
    return { kind: "waiting" };
  for (const session of sessions) {
    signal?.throwIfAborted();
    const child = Bun.spawn(
      [
        launcher,
        "sessions",
        "status",
        session.sessionId,
        "--json",
        "-C",
        session.invocationRoot,
      ],
      { stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    const abort = () => {
      child.kill();
    };
    signal?.addEventListener("abort", abort, { once: true });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).finally(() => {
      signal?.removeEventListener("abort", abort);
    });
    signal?.throwIfAborted();
    if (code !== 0) {
      const firstLine = stderr.trim().split("\n")[0];
      const message =
        firstLine === undefined || firstLine.length === 0
          ? "Installed Fungi could not check the saved Session before restarting"
          : firstLine;
      let refusal: unknown;
      try {
        refusal = JSON.parse(stdout);
      } catch (cause) {
        throw new Error(message, { cause });
      }
      if (refusalSchema.safeParse(refusal).success) {
        return { kind: "changed" };
      }
      throw new Error(message);
    }
    const status = statusSchema.parse(JSON.parse(stdout));
    if (status.sessionId !== session.sessionId)
      throw new Error(
        "Installed Fungi selected a different Session during update",
      );
    if (status.activity.queue.state !== "idle") return { kind: "waiting" };
  }
  if ((await realpath(link)) !== launcher) return { kind: "changed" };
  if (
    buildId !== undefined &&
    (await readInstalledLocalClientBuildId(launcher)) !== buildId
  )
    return { kind: "changed" };
  const session = sessions[0];
  if (session === undefined) return undefined;
  return { kind: "restart", launcher, session };
}

/** Run only after the old client's terminal and Session scopes have closed. */
export async function resumeInstalledUpdate(
  update: Extract<InstalledUpdateRestart, { kind: "restart" }>,
): Promise<void> {
  const child = Bun.spawn(
    [
      update.launcher,
      "sessions",
      "resume",
      update.session.sessionId,
      "-C",
      update.session.invocationRoot,
    ],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        FUNGI_UPDATED_FROM: process.env.FUNGI_BUNDLED_BUILD_ID ?? "source",
      },
    },
  );
  const code = await child.exited;
  if (code !== 0)
    throw new Error(
      `Updated Fungi exited with status ${String(code)}; run fungi sessions resume ${update.session.sessionId} -C ${update.session.invocationRoot}`,
    );
}
export type UpdateDraftCheckpoint = () => ParakeetDraftCheckpoint;
type RegisteredCheckpoint = Readonly<{ checkpoint: UpdateDraftCheckpoint }>;

/** Only live callback registrations, never draft text or journal state. */
export function createUpdateDraftCheckpointBarrier() {
  const mounted = new Map<string, Set<RegisteredCheckpoint>>();
  return {
    register: (
      address: string,
      checkpoint: UpdateDraftCheckpoint,
    ): (() => void) => {
      const active = mounted.get(address) ?? new Set<RegisteredCheckpoint>();
      const registration = { checkpoint };
      active.add(registration);
      mounted.set(address, active);
      return () => {
        if (!active.delete(registration)) return;
        if (active.size === 0) mounted.delete(address);
      };
    },
    checkpoint: (addresses: readonly string[]): void => {
      if (addresses.length === 0)
        throw new Error("No selected Session is ready to checkpoint");
      for (const address of addresses)
        if (!mounted.has(address))
          throw new Error(
            "A selected conversation is not ready to save its draft",
          );
      // Save other mounted panes too. The caller must hand off synchronously
      // after this returns; Parakeet owns all journal writes and later hydration.
      for (const active of mounted.values())
        for (const { checkpoint } of active) {
          const result = checkpoint();
          if (result.status === "failed")
            throw new Error(`Restart cancelled: ${result.reason}`);
        }
    },
  };
}
