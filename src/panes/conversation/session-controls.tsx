import { useEffect, useRef } from "react";
import {
  contributeSessionCommands,
  type ChatAccount,
  type ModelAccountContext,
  type ParakeetSession,
} from "@fungi.computer/parakeet/headless";
import type { WhistleRuntime } from "@fungi.computer/whistle";

/** Where each supplier says a person can see what is left. */
const usagePages = new Map([
  ["openai", "https://chatgpt.com/settings/usage"],
  ["anthropic", "Settings > Usage in Claude"],
]);

/** This person's model accounts; a Fungi Team pays with credit. */
async function chatAccounts(
  account: ModelAccountContext | undefined,
  signal: AbortSignal,
): Promise<readonly ChatAccount[]> {
  const access = (await account?.owner.access(signal)) ?? [];
  return access.map(({ providerId, providerName, type, allowance }) => ({
    providerId,
    name: providerName,
    pays:
      providerId === "fungi"
        ? "credit"
        : type === "oauth"
          ? "subscription"
          : "key",
    usagePage: usagePages.get(providerId),
    allowance,
  }));
}

/**
 * A selected Session owns its host commands: Session reading, the queue,
 * resume and new. Goal, loop and every other extension command arrive from
 * the Session's advertised catalog through Parakeet.
 */
export function useSessionControls(
  input: Readonly<{
    session: ParakeetSession;
    commands: Pick<WhistleRuntime, "contribute">;
    /** This person's model logins; undefined when the host has none. */
    account: ModelAccountContext | undefined;
    resume: (() => void | Promise<void>) | undefined;
    create: (() => void | Promise<void>) | undefined;
    onForked: ((sessionId: string) => void | Promise<void>) | undefined;
    onTitled: ((title: string | null) => void | Promise<void>) | undefined;
  }>,
) {
  const { session, commands } = input;
  const view = useRef(input);
  view.current = input;
  const available = input.resume !== undefined;
  const forkAvailable = input.onForked !== undefined;
  useEffect(() => {
    let current = true;
    const selected = () => current && view.current.session === session;
    const lease = contributeSessionCommands(commands, session, {
      sourceId: "tui-session",
      namespace: "session",
      sessionResumeAvailable: available,
      accounts: (signal) => chatAccounts(view.current.account, signal),
      credit: async (signal) => view.current.account?.owner.credit?.(signal),
      sessionResume: async () => {
        if (selected()) await view.current.resume?.();
      },
      forkAvailable,
      onForked: async (sessionId: string) => {
        if (selected()) await view.current.onForked?.(sessionId);
      },
      onTitled: async (title: string | null) => {
        if (selected()) await view.current.onTitled?.(title);
      },
    });
    return () => {
      current = false;
      lease.dispose();
    };
  }, [commands, session, available, forkAvailable]);
  useEffect(() => {
    let current = true;
    const lease = commands.contribute({
      sourceId: "tui-frame",
      namespace: "tui",
      commands: [
        {
          id: "new",
          title: "New conversation",
          category: "Conversation",
          projections: {
            palette: { order: -1 },
            slash: { aliases: ["new"], order: 9 },
          },
          handler: async () => {
            if (!current || view.current.session !== session)
              throw new Error("The selected Session changed.");
            const create = view.current.create;
            if (create === undefined)
              throw new Error(
                "Starting a new Session is unavailable for this connection.",
              );
            await create();
          },
        },
      ],
    });
    return () => {
      current = false;
      lease.dispose();
    };
  }, [commands, session]);
}
