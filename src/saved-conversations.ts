import type { PrivateLocalSessionDiscovery } from "@fungi.computer/truffle/service";
import {
  hasSavedDraft,
  type ParakeetDraftStorage,
} from "@fungi.computer/parakeet/headless";
import { tuiDraftStorage } from "./button/draft-storage.js";

/** Human history keeps conversation facts and client drafts, never untouched Sessions. */
export function savedConversations(
  discovery: PrivateLocalSessionDiscovery,
  storage: ParakeetDraftStorage = tuiDraftStorage,
): PrivateLocalSessionDiscovery {
  const owners = new Map(
    discovery.agents.map((agent) => [agent.databasePath, agent.agentId]),
  );
  const sessions = discovery.sessions.filter((session) => {
    if (session.hasContent) return true;
    const agentId = owners.get(session.databasePath);
    return (
      agentId !== undefined &&
      hasSavedDraft({ agentId, sessionId: session.sessionId }, storage)
    );
  });
  return {
    ...discovery,
    sessions,
    agents: discovery.agents.map((agent) => {
      const visible = sessions.filter(
        (session) => session.databasePath === agent.databasePath,
      );
      return {
        ...agent,
        sessionCount: visible.length,
        updatedAt: visible[0]?.updatedAt,
      };
    }),
  };
}
