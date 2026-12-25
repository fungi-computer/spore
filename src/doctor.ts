import {
  verifyLocalProviderApiKey,
  subscriptionNeedsSignIn,
  LocalApiKeyRefusal,
  type LocalAuthCliOptions,
} from "@fungi.computer/truffle/auth";
import { Cli } from "@fungi.computer/lantern";
import { Writable } from "node:stream";
import { isatty } from "node:tty";
import process from "node:process";
import { z } from "zod";
import { reportFailure } from "./button/log-event.js";
import {
  sandboxFullAccessNotice,
  type PrivateLocalServiceManager,
} from "@fungi.computer/truffle";
import {
  inactiveSubscriptionNotice,
  inactiveSubscriptions,
  type SavedCredential,
} from "@fungi.computer/truffle/login";

/** Report public account metadata and provider readiness without displaying credentials. */
export async function runDoctor(options: {
  models: NonNullable<LocalAuthCliOptions["models"]>;
  /** The saved credentials, to name subscription sign-ins no slot serves. */
  saved?: () => Promise<readonly SavedCredential[]>;
  fungiAccount: () => ReturnType<
    typeof import("@fungi.computer/truffle").readFungiAccountStatus
  >;
  endpoint?: string | undefined;
  version: string;
  /** Why the OS sandbox cannot start in this folder, or undefined when it can. */
  sandbox: () => ReturnType<
    typeof import("@fungi.computer/truffle").probeLocalSandbox
  >;
  /** Why an enrolled machine's sign-in no longer keeps it on its Team. */
  machineSignIn?: () => Promise<string | undefined>;
  /** Probe/start without replacing a running service of any build. */
  localServiceStart: PrivateLocalServiceManager["start"];
  interactive?: boolean;
  /** Instructions name TUI commands when this runs in an admitted pane. */
  inPane?: boolean;
  write: (message: string) => void;
  connect?: (url: string) => Promise<boolean>;
}): Promise<boolean> {
  let passed = true;
  const cli = new Cli({
    brand: "fungi",
    output: Object.assign(
      new Writable({
        write(chunk: string | Uint8Array, _encoding, callback) {
          options.write(chunk.toString());
          callback();
        },
      }),
      { columns: isatty(process.stdout.fd) ? process.stdout.columns : 80 },
    ),
    interactive:
      options.inPane === true ? false : (options.interactive ?? false),
  });
  const checklist = cli.checklist();
  const message = (text: string) => {
    if (options.inPane === true) cli.message(text);
    else cli.info(text);
  };
  const report = (label: string, ok: boolean, detail: string) => {
    if (!ok) passed = false;
    if (options.inPane === true)
      cli.message(`${ok ? "PASS" : "FAIL"} ${label}: ${detail}`);
    else checklist(label, ok, detail);
  };
  // Setup the person has not done yet is not a failure: it is listed as SETUP
  // and does not fail the run.
  const setup = (label: string, detail: string) => {
    message(`SETUP ${label}: ${detail}`);
  };
  const login = options.inPane === true ? "/login" : "fungi login";
  const fungiLogin =
    options.inPane === true ? "/login" : "fungi login --provider fungi";
  const doctor = options.inPane === true ? "/doctor" : "fungi doctor";
  message("Installation checks");
  try {
    const service = await options.localServiceStart({ replaceRunning: false });
    const diagnostics = service.diagnostics;
    report(
      "Local diagnostics",
      diagnostics.state === "active",
      diagnostics.state === "active"
        ? `ACTIVE · build ${service.version.slice(0, 12)}`
        : `FAILED ${diagnostics.code} since ${diagnostics.since}`,
    );
  } catch (cause) {
    reportFailure("doctor-local-service-check", cause);
    report(
      "Local service",
      false,
      cause instanceof Error
        ? cause.message
        : "Local service startup failed; see the Local diagnostics log",
    );
  }
  const { header } = z
    .object({
      header: z.object({ glibcVersionRuntime: z.string().optional() }),
    })
    .parse(process.report.getReport());
  message(`Platform: ${process.platform} ${process.arch}`);
  message(
    `glibc: ${process.platform === "linux" ? (header.glibcVersionRuntime ?? "not detected") : "not applicable"}`,
  );
  try {
    const reason = options.sandbox();
    if (reason === undefined) report("Sandbox", true, "starts in this folder");
    else {
      const { what, fix } = sandboxFullAccessNotice(reason);
      setup("Sandbox", `${what} ${fix}`);
    }
  } catch (cause) {
    reportFailure("doctor-sandbox-check", cause);
    report(
      "Sandbox",
      false,
      cause instanceof Error ? cause.message : String(cause),
    );
  }
  try {
    const account = await options.fungiAccount();
    if (account === undefined)
      setup("Fungi sign-in", "Not signed in to Fungi. Optional.");
    else
      report(
        "sign-in",
        true,
        account.team !== undefined
          ? `Saved Fungi login · ${account.team.name}`
          : `Saved Fungi login; choose a Team with ${fungiLogin}`,
      );
  } catch (cause) {
    reportFailure("doctor-team-auth-check", cause);
    report("sign-in", false, "Could not read saved login");
  }
  let modelProviderReady = false;
  let savedSubscription = false;
  try {
    const account = await options.fungiAccount();
    const configured =
      account?.team !== undefined &&
      (await options.models.checkAuth("fungi")) !== undefined;
    if (configured) {
      modelProviderReady = true;
      report("Fungi models", true, "selected Team ready");
    } else if (account === undefined)
      setup("Fungi models", "Not set up. Optional.");
    else report("Fungi models", false, `Sign in to Fungi with ${fungiLogin}`);
  } catch (cause) {
    reportFailure("doctor-model-check", cause);
    report("Fungi models", false, "Could not check provider configuration");
  }
  try {
    const inactive = inactiveSubscriptions(
      (await options.saved?.()) ?? [],
      options.models.getProviders(),
    );
    for (const entry of inactive)
      setup(entry.providerName, inactiveSubscriptionNotice);
  } catch (cause) {
    reportFailure("doctor-inactive-subscription-check", cause);
    report("Saved sign-ins", false, "Could not read saved sign-ins");
  }
  for (const [providerId, name] of [
    ["openai", "OpenAI"],
    ["anthropic", "Anthropic"],
  ] as const) {
    try {
      const auth = await options.models.checkAuth(providerId);
      if (auth !== undefined) {
        const label =
          auth.type === "oauth" && providerId === "openai" ? "ChatGPT" : name;
        if (auth.type === "oauth") {
          if (await subscriptionNeedsSignIn(options.models, providerId))
            report(label, false, `Sign in again. Run ${login}.`);
          else {
            savedSubscription = true;
            setup(
              label,
              "Saved subscription sign-in; not checked with provider",
            );
          }
        } else {
          const verification = await verifyLocalProviderApiKey(
            options.models,
            providerId,
          );
          modelProviderReady = true;
          report(
            label,
            true,
            verification === "limited"
              ? "Limited API key; Models access not verified (HTTP 403)"
              : "API key verified",
          );
        }
      }
    } catch (cause) {
      reportFailure("doctor-provider-auth-check", cause);
      report(
        name,
        false,
        cause instanceof LocalApiKeyRefusal
          ? cause.message
          : "Could not check provider configuration",
      );
    }
  }
  try {
    const ended = await options.machineSignIn?.();
    if (ended !== undefined) report("Team machine", false, ended);
  } catch (cause) {
    reportFailure("doctor-machine-sign-in-check", cause);
    report("Team machine", false, "Could not check this computer's sign-in");
  }
  const url =
    options.endpoint === undefined
      ? "https://fungi.computer"
      : new URL(options.endpoint).origin;
  try {
    const reachable = await (
      options.connect ??
      (async (address) => {
        const response = await fetch(address, {
          method: "HEAD",
          signal: AbortSignal.timeout(5000),
          redirect: "error",
        });
        return response.status < 500;
      })
    )(url);
    report(
      "connectivity",
      reachable,
      reachable
        ? "HTTP endpoint reachable"
        : `Endpoint unavailable. Check your network connection, then run ${doctor}.`,
    );
  } catch (cause) {
    reportFailure("doctor-connectivity-check", cause);
    report(
      "connectivity",
      false,
      `Check your network connection, then run ${doctor}.`,
    );
  }
  report("version", true, options.version + " (installed)");
  message(
    modelProviderReady
      ? options.inPane === true
        ? "Ready. Send a message in chat."
        : "Next: run fungi."
      : savedSubscription
        ? options.inPane === true
          ? "Saved subscription sign-in. It will be checked when a turn starts."
          : "Next: run fungi; your saved subscription will be checked when a turn starts."
        : `Next: ${login} to connect a model.`,
  );
  return passed;
}
