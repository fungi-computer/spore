import { expect, test } from "bun:test";
import { runFungiCli } from "../src/cli.js";
import { footerLayout } from "../src/button/footer-layout.js";

test("a narrow footer keeps a readable model name instead of cutting its id", () => {
  const layout = footerLayout({
    width: 22,
    status: "● idle workspace · sandboxed",
    compactStatus: "● idle",
    model: "openai/gpt-5.6-terra (medium)",
  });
  expect(layout.modelText).toBe("gpt-5.6-terra");
});

test("status keeps both account and model instructions inside the TUI", async () => {
  const previous = process.env.FUNGI_TUI_PANE;
  let output = "";
  process.env.FUNGI_TUI_PANE = "1";
  try {
    await runFungiCli(["status"], {
      stdout: {
        write: (text) => {
          output += String(text);
          return true;
        },
      },
      authModels: {
        getProviders: () => [],
        getAuth: () => Promise.resolve(undefined),
        checkAuth: () => Promise.resolve(undefined),
        login: () => Promise.reject(new Error("unused")),
        logout: () => Promise.resolve(),
      },
    });
    expect(output).toContain("Fungi: not signed in. Use /login.");
    expect(output).toContain("No model connected. Use /login.");
    expect(output).not.toContain("fungi login");
  } finally {
    if (previous === undefined) delete process.env.FUNGI_TUI_PANE;
    else process.env.FUNGI_TUI_PANE = previous;
  }
});
