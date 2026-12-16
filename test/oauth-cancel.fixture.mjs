// Exercise the real CLI and auth signal owner; only the external OAuth wait is fake.
import process from "node:process";
import { PassThrough } from "node:stream";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { fungiCliFailureLine, runFungiCli } from "../dist/cli.js";

try {
  await runFungiCli(["login", "--provider", "openai", "--auth-type", "oauth"], {
    stdin: new PassThrough(),
    interactive: false,
    authModels: {
      getProviders: () => [openaiProvider()],
      getAuth: () => Promise.resolve(undefined),
      checkAuth: () => Promise.resolve(undefined),
      logout: () => Promise.resolve(),
      login: (_provider, _type, interaction) =>
        new Promise((_resolve, reject) => {
          process.stdout.write("Waiting for browser sign-in…\n");
          interaction.signal.addEventListener(
            "abort",
            () => {
              reject(
                new globalThis.DOMException(
                  "The operation was aborted.",
                  "AbortError",
                ),
              );
            },
            { once: true },
          );
        }),
    },
  });
} catch (cause) {
  process.stderr.write(fungiCliFailureLine(cause));
  process.exitCode = 1;
}
