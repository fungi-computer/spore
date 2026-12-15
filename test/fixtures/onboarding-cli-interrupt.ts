import { runFungiCli } from "../../src/cli.js";
import { openPrivateModels } from "@fungi.computer/truffle";

const providers = (await openPrivateModels())
  .getProviders()
  .filter((provider) => provider.id === "openai");
await runFungiCli(
  [],
  {
    interactive: true,
    authModels: {
      getProviders: () => providers,
      getAuth: () => Promise.resolve(undefined),
      checkAuth: () => Promise.resolve(undefined),
      login: () => Promise.reject(new Error("Unexpected real login")),
      logout: () => Promise.resolve(),
    },
  },
  {
    runAuth: async (_command, options) => {
      if (options?.interaction === undefined)
        throw new Error("Missing sign-in interaction");
      await options.interaction.prompt({
        type: "secret",
        message: "Enter fixture API key",
      });
    },
  },
);
process.stdout.write("CLI_SETUP_FINISHED\n");
