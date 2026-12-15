import { test, expect } from "bun:test";
import { runFungiCli } from "../src/cli.js";

test("sessions list labels a saved conversation with no title as Untitled", async () => {
  let output = "";
  await runFungiCli(
    ["sessions", "list"],
    {
      cwd: import.meta.dir,
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      createServiceManager: () => ({
        discover: async () => ({
          agents: [],
          problems: [],
          sessions: [
            {
              hasContent: true,
              databasePath: "fixture/agent.sqlite",
              sessionId: "fixture-session",
              title: "",
              createdAt: 1,
              updatedAt: 1,
              resume: async () => {
                throw new Error("Listing must not resume a Session");
              },
            },
          ],
        }),
      }),
    },
  );
  expect(output).toContain("1. Untitled  fixture-session");
});

test("sessions list hides an untouched saved session", async () => {
  let output = "";
  await runFungiCli(
    ["sessions", "list"],
    {
      cwd: import.meta.dir,
      stdout: {
        write: (chunk) => {
          output += String(chunk);
          return true;
        },
      },
    },
    {
      createServiceManager: () => ({
        discover: async () => ({
          root: import.meta.dir,
          agents: [
            {
              agentId: "untouched-fixture",
              databasePath: "/fixture/empty.sqlite",
              sessionCount: 1,
            },
          ],
          problems: [],
          sessions: [
            {
              databasePath: "/fixture/empty.sqlite",
              sessionId: "untouched",
              title: "",
              hasContent: false,
              createdAt: 1,
              updatedAt: 1,
              resume: async () => {
                throw new Error("Listing must not resume a Session");
              },
            },
          ],
        }),
      }),
    },
  );
  expect(output).toContain("No saved conversations");
  expect(output).not.toContain("Untitled");
});
