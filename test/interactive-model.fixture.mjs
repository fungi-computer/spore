// The same embedded service seam as acp-stdio.proof.mjs: provider traffic stays offline.
import process from "node:process";
import { join } from "node:path";
import { openPrivateModels } from "../../../runtimes/local/dist/local-models.js";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { openPrivateLocalRuntimeHost } from "@fungi.computer/truffle";
import { runPrivateLocalService } from "../../../runtimes/local/dist/private-local-service-listener.js";

const mode = process.argv[3];
const transportFailure =
  mode === "provider-error" || mode === "provider-offline";
// Local verifies the saved fixture key before offering its catalog. Keep
// verification independent of the inference failures exercised below.
globalThis.fetch = async (input, init) => {
  const request = new globalThis.Request(input, init);
  if (
    request.method === "GET" &&
    request.url === "https://api.openai.com/v1/models"
  )
    return globalThis.Response.json({ data: [] });
  if (
    !transportFailure ||
    request.url !== "https://api.openai.com/v1/responses"
  )
    throw new Error("Unexpected request in the offline OpenAI fixture");
  if (mode === "provider-offline")
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("Fixture connection refused"), {
        code: "ECONNREFUSED",
      }),
    });
  return globalThis.Response.json(
    { error: { code: "invalid_api_key", message: "FTUX_PROVIDER_REJECTED" } },
    { status: 401 },
  );
};
const faux = fauxProvider({
  provider: "openai",
  models:
    mode === "builtin-panes"
      ? [{ id: "ftux-model-with-a-long-name" }]
      : undefined,
  tokensPerSecond: 100,
  tokenSize: { min: 1, max: 1 },
});
faux.setResponses(
  mode === "approval"
    ? [
        fauxAssistantMessage(
          fauxToolCall("execute", {
            code: `const request = {executable:"git",args:["add","README.md"]};
const denied = await env.computers.local.exec(request);
if (!denied.sandbox?.likelyDenied) throw new Error("FTUX expected a sandbox denial before approval");
return await env.computers.local.exec({...request,escape:{justification:"Stage README.md in the disposable FTUX project"}});`,
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("FTUX_APPROVED"),
      ]
    : [fauxAssistantMessage("FTUX_REPLY: Your terminal Agent is ready.")],
);
const models = transportFailure
  ? await openPrivateModels(
      join(process.env.XDG_CONFIG_HOME, "fungi/credentials.json"),
    )
  : createModels();
if (!transportFailure) models.setProvider(faux.provider);
const modelId = transportFailure ? "gpt-6-sol" : faux.getModel().id;
await runPrivateLocalService(
  process.argv[2],
  (options) =>
    openPrivateLocalRuntimeHost(
      {
        ...options,
        providerId: faux.provider.id,
        modelId,
      },
      models,
    ),
  async () => ({
    failures: [],
    models: [
      {
        providerId: faux.provider.id,
        providerName: "OpenAI (fixture)",
        id: modelId,
        name: "FTUX model",
        reasoning: [],
      },
    ],
  }),
);
