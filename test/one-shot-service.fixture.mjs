// A real Local service on an offline model, for `fungi run` from the outside.
import process from "node:process";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { openPrivateLocalRuntimeHost } from "@fungi.computer/truffle";
import { runPrivateLocalService } from "../../../runtimes/local/dist/private-local-service-listener.js";

const [, , directory, mode] = process.argv;
globalThis.fetch = () =>
  Promise.reject(new Error("The one-shot fixture stays offline"));
const faux = fauxProvider({ provider: "openai" });
const replies = {
  empty: [fauxAssistantMessage([])],
  thinking: [fauxAssistantMessage([fauxThinking("I should go on.")])],
  // A step with words, then a reply without any.
  "step-then-empty": [
    fauxAssistantMessage(
      [
        { type: "text", text: "I will look first." },
        fauxToolCall("execute", { code: "return 1" }),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage([]),
  ],
  length: [fauxAssistantMessage("half an ans", { stopReason: "length" })],
};
faux.setResponses(replies[mode]);
const models = createModels();
models.setProvider(faux.provider);
const modelId = faux.getModel().id;
await runPrivateLocalService(
  directory,
  (options) =>
    openPrivateLocalRuntimeHost(
      { ...options, providerId: faux.provider.id, modelId },
      models,
    ),
  () => Promise.resolve({ failures: [], models: [] }),
);
