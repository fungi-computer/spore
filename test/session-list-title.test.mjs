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
