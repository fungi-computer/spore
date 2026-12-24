import { serviceDirectory } from "../../../../runtimes/local/dist/private-local-service-discovery.js";
import process from "node:process";
import { appendFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { sleep } from "bun";
import {
  fauxProvider,
  fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import { openPrivateModels } from "../../../../runtimes/local/dist/local-models.js";
import { openPrivateLocalRuntimeHost } from "../../../../runtimes/local/dist/private-local-runtime-host.js";
import { runPrivateLocalService } from "../../../../runtimes/local/dist/private-local-service-listener.js";
import { join } from "node:path";

const [, , marker, directory, started, release] = process.argv;
if (marker !== "--internal-service" || !directory || !started || !release)
  throw new Error("Missing disposable busy-service paths");
const trace = process.env.FUNGI_UPDATE_PROOF_TRACE;
if (!trace) throw new Error("Missing disposable process trace");
await appendFile(
  trace,
  JSON.stringify({
    at: new Date().toISOString(),
    pid: process.pid,
    args: process.argv.slice(1),
    build: process.env.FUNGI_BUNDLED_BUILD_ID,
  }) + "\n",
);
const models = await openPrivateModels(
  join(process.env.HOME, ".fungi/credentials.json"),
);
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses([
  async (_context, options) => {
    await writeFile(started, "running");
    const deadline = Date.now() + 30_000;
    while (!existsSync(release)) {
      options?.signal?.throwIfAborted();
      if (Date.now() >= deadline)
        throw new Error("Busy update proof was not released");
      await sleep(20);
    }
    return fauxAssistantMessage("Other window completed");
  },
]);
await serviceDirectory(directory);
await runPrivateLocalService(
  directory,
  (input) =>
    openPrivateLocalRuntimeHost(
      {
        ...input,
        providerId: faux.getModel().provider,
        modelId: faux.getModel().id,
      },
      models,
    ),
  () => Promise.resolve({ models: [], failures: [] }),
);
