import type { SessionMessage } from "@fungi.computer/session-wire";
import type {
  PrivateLocalEffectiveModel,
  PrivateLocalServiceManager,
} from "@fungi.computer/truffle/service";
import type { SessionModelChoice } from "@fungi.computer/parakeet/headless";

/** Auth-status transport fixture for a catalog with verified API keys. */
export function configuredModelAccess(
  models: readonly SessionModelChoice[],
): Awaited<ReturnType<PrivateLocalServiceManager["auth"]>> {
  return {
    kind: "status",
    providers: [
      ...new Map(models.map((model) => [model.providerId, model])).values(),
    ].map((model) => ({
      providerId: model.providerId,
      providerName: model.providerName,
      state: "configured",
      verified: true,
      type: "api_key",
    })),
  };
}

/** A durable assistant reply: the footer labels this model, not the next-turn preference. */
export function modelHistory(
  provider: string,
  model: string,
): readonly SessionMessage[] {
  return [
    {
      id: "model-history",
      commandId: "model-history-turn",
      sequence: 1,
      value: {
        role: "assistant",
        api: "pi",
        provider,
        model,
        content: [{ type: "text", text: "Saved conversation." }],
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 1,
      },
    },
  ];
}

/** A session that inherits the first configured model until it has an override. */
export function inheritedModel(
  model: SessionModelChoice | undefined,
): PrivateLocalEffectiveModel {
  if (!model) throw new Error("No model configured");
  return {
    agentName: "Shiitake",
    providerId: model.providerId,
    providerName: model.providerName,
    modelId: model.id,
    modelName: model.name,
    credential: { kind: "api_key", source: "Fixture key" },
    label: `Shiitake · ${model.name} · Fixture key`,
  };
}
