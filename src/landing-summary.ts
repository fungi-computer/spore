import {
  capturePrivateLocalConfigRoot,
  type PrivateLocalConfigRoot,
} from "@fungi.computer/truffle";
import { formatModelWithLevel } from "@fungi.computer/parakeet/headless";
import type { Models } from "@earendil-works/pi-ai";
import {
  type PrivateLocalAgentChoice,
  readFungiAccountStatus,
  resolveAgentStartupModel,
} from "@fungi.computer/truffle";
import type { LandingSummary } from "./landing.js";
import {
  LocalApiKeyRefusal,
  subscriptionNeedsSignIn,
  verifyLocalProviderApiKey,
} from "@fungi.computer/truffle/auth";
import { readMachineSignInNotice } from "@fungi.computer/truffle/login";
import { reportFailure } from "./button/log-event.js";

/**
 * The Fungi account and Team, and the model a new Session would start with.
 * No Agent yet means a new Agent; one Agent is the Agent the new chat uses;
 * several Agents leave the choice to the person, so no single model is shown.
 */
export async function readLandingSummary(
  models: Models,
  agents: readonly Pick<PrivateLocalAgentChoice, "databasePath">[],
  signal: AbortSignal,
  options: {
    configRoot?: PrivateLocalConfigRoot;
    credentialPath?: string;
  } = {},
): Promise<LandingSummary> {
  const configRoot = options.configRoot ?? capturePrivateLocalConfigRoot();
  const [login, model] = await Promise.all([
    readFungiAccountStatus(options),
    agents.length > 1
      ? null
      : resolveAgentStartupModel({
          models,
          configRoot,
          databasePath: agents[0]?.databasePath,
          signal,
        }),
  ]);
  let modelAccount: string | undefined;
  let issue: string | undefined;
  let recovery: string | undefined;
  if (model !== null) {
    const auth = await models.checkAuth(model.providerId);
    if (auth?.type === "api_key") {
      const provider = models
        .getProviders()
        .find((one) => one.id === model.providerId);
      const name = provider?.name ?? model.providerId;
      if (model.providerId === "openai" || model.providerId === "anthropic") {
        try {
          const verification = await verifyLocalProviderApiKey(
            models,
            model.providerId,
            signal,
          );
          modelAccount =
            verification === "limited"
              ? `${name} API key · limited (Models access not verified)`
              : `${name} API key verified`;
        } catch (cause) {
          if (!(cause instanceof LocalApiKeyRefusal)) throw cause;
          issue = cause.message;
          if (cause.reason === "unreachable" || cause.reason === "unavailable")
            modelAccount = "Sign-in not verified";
        }
      } else modelAccount = `${name} API key configured`;
    } else if (
      await subscriptionNeedsSignIn(models, model.providerId, signal)
    ) {
      const provider = models
        .getProviders()
        .find((one) => one.id === model.providerId);
      const name = provider?.name ?? model.providerId;
      modelAccount = `${name} · Sign in again`;
      recovery = `${name} sign-in expired. Run /login to sign in again.`;
    } else
      modelAccount =
        auth === undefined
          ? "Sign in required"
          : `Signed in with ${model.providerId}`;
  }
  return {
    account:
      login === undefined
        ? modelAccount
        : `Fungi · ${login.team?.name ?? "no Team chosen"}`,
    model:
      model === null || issue !== undefined
        ? undefined
        : formatModelWithLevel(
            { provider: model.providerId, model: model.modelId },
            model.reasoning,
          ),
    issue,
    // The background service has no screen: an enrolled machine that lost its
    // sign-in is said here.
    recovery:
      (login === undefined
        ? undefined
        : await readMachineSignInNotice({
            configRoot,
            credentialPath: options.credentialPath ?? configRoot.credentialPath,
            // A hung Hub must not hold the start screen.
            signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
          }).catch((cause: unknown) => {
            reportFailure("landing-machine-sign-in", cause);
            return undefined;
          })) ?? recovery,
  };
}
