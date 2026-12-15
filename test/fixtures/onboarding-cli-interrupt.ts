import { runFungiCli } from "../../src/cli.js";

// Exercise the real Models, runAuth and credential-store path in the child's isolated HOME.
await runFungiCli([], { interactive: true });
process.stdout.write("CLI_SETUP_FINISHED\n");
