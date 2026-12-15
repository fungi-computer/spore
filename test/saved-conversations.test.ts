import { expect, test } from "bun:test";
import type { PrivateLocalSessionDiscovery } from "@fungi.computer/truffle/service";
import { savedConversations } from "../src/saved-conversations.js";

const discovery: PrivateLocalSessionDiscovery = {
  agents: [
    {
      agentId: "owner",
      databasePath: "/fixture/store.sqlite",
      sessionCount: 1,
    },
  ],
  problems: [],
  sessions: [
    {
      databasePath: "/fixture/store.sqlite",
      sessionId: "untouched",
      title: "",
      hasContent: false,
      createdAt: 1,
      updatedAt: 3,
      resume: () =>
        Promise.reject(new Error("Discovery must not open a Session")),
    },
    {
      databasePath: "/fixture/store.sqlite",
      sessionId: "conversation",
      title: "",
      hasContent: true,
      createdAt: 1,
      updatedAt: 2,
      resume: () =>
        Promise.reject(new Error("Discovery must not open a Session")),
    },
  ],
};

test("history hides untouched Sessions and keeps conversations whose selected branch has no title", () => {
  const visible = savedConversations(discovery, {
    getItem: () => null,
    setItem: () => {
      throw new Error("History listing must not write drafts");
    },
    removeItem: () => {
      throw new Error("History listing must not remove drafts");
    },
  });
  expect(visible.sessions.map((session) => session.sessionId)).toEqual([
    "conversation",
  ]);
  expect(visible.agents[0]).toMatchObject({ sessionCount: 1, updatedAt: 2 });
  expect(discovery.sessions).toHaveLength(2);
});

test("history retains a Session with an unsent client draft before its first message", () => {
  const visible = savedConversations(discovery, {
    getItem: () =>
      JSON.stringify({ draft: "Keep my unsent work", pending: [] }),
    setItem: () => {
      throw new Error("History listing must not write drafts");
    },
    removeItem: () => {
      throw new Error("History listing must not remove drafts");
    },
  });
  expect(visible.sessions.map((session) => session.sessionId)).toEqual([
    "untouched",
    "conversation",
  ]);
  expect(visible.agents[0]).toMatchObject({ sessionCount: 2, updatedAt: 3 });
});
