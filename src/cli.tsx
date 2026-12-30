#!/usr/bin/env bun
// Must stay first: it ends a deleted-folder launch before other modules load.
import "./working-folder-guard.js";
import { quote } from "shell-quote";
import { quote as quoteShellArgument } from "shescape/stateless";
import { reportFailure } from "./button/log-event.js";
import {
  capturePrivateLocalConfigRoot,
  type PrivateLocalConfigRoot,
} from "@fungi.computer/truffle";
import almanacClient from "@fungi.computer/shiitake-extensions/almanac/client";
import { userFacingCause } from "./panes/conversation/user-facing-cause.js";
import { displayText } from "./shell/display-text.js";
import { savedConversations } from "./saved-conversations.js";
import { sessionChoiceDisplay } from "./session-choice-display.js";
import questionClient from "@fungi.computer/shiitake-extensions/question/client";
import goalClient from "@fungi.computer/shiitake-extensions/goal/client";
import loopClient from "@fungi.computer/shiitake-extensions/loop/client";
import planClient from "@fungi.computer/shiitake-extensions/plan/client";
import subagentsClient from "@fungi.computer/shiitake-extensions/subagents/client";
import corralClient from "@fungi.computer/corral";
import { createRequire } from "node:module";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lstatSync, realpathSync } from "node:fs";
import { agentsCommandHelp, runAgentsCommand } from "./agents-command.js";
import {
  runSchedulesCommand,
  schedulesCommandHelp,
} from "./schedules-command.js";
import { resolveWorkingFolder } from "./working-folder.js";
import { discoveryProblemMessage } from "./session-navigation.js";
import { runVmCommand, type VmRunner } from "./vm-command.js";
import { nativeVmRunner } from "./vm-native-runner.js";
import {
  runComputersCommand,
  type ComputersCommandOwners,
} from "./computers-command.js";
import process from "node:process";
import { Readable, Writable } from "node:stream";
import { readComputerCreateInput } from "./computer-create-input.js";
import { parseArgs } from "node:util";
import { privateLocalServiceVersion } from "@fungi.computer/truffle/service";
import {
  formatLocalUpgradeNotice,
  formatLocalFolderUpgradeNotice,
  upgradeLocalFolder,
  upgradeLocalHome,
} from "@fungi.computer/truffle/upgrade";
import { Cli, isCancel } from "@fungi.computer/lantern";
import { z } from "zod";
import { Schema } from "effect";
import {
  loginAllowed,
  subscriptionKillSwitchFrom,
} from "@fungi.computer/veil/model-credentials";
import type { OneShotRunOptions } from "./one-shot-run.js";
import type { TuiCliDependencies } from "./cli-runtime.js";
import type { LocalAcpStdioOptions } from "@fungi.computer/truffle/acp-stdio";
import type { LocalAuthCliOptions } from "@fungi.computer/truffle/auth";
import {
  localLoginProviders,
  readMachineSignInNotice,
} from "@fungi.computer/truffle/login";
import {
  createPrivateCredentialStore,
  openPrivateModels,
  listPrivateTeamComputers,
  startPrivateTeamComputer,
  mintPrivateComputerSshCertificate,
  pipePrivateComputerSsh,
  createPrivateTeamComputer,
  deletePrivateTeamComputer,
  readPrivateComputerPrices,
  describePrivateTeamComputer,
  stopPrivateTeamComputer,
  attachPrivateLocalComputer,
  detachPrivateLocalComputer,
  listPrivateLocalComputers,
  signInFungiAccount,
  signInFungiAccountWithDeviceCode,
  type FungiDeviceCode,
  launchPlatformBrowser,
  platformBrowserAvailable,
  runTrackerGitCredential,
  signOutFungiAccount,
  runPrivateLocalComputer,
  readFungiAccountStatus,
  runFungiAccountCommand,
  parseFungiMcpEndpoint,
  saveOysterMcpKey,
  probeLocalSandbox,
  type PrivateFungiAccountLoginOptions,
  type PrivateFungiAccountLogoutResult,
  type FungiAccountTeam,
  readFungiSignIn,
} from "@fungi.computer/truffle";
import {
  createPrivateLocalServiceManager,
  LocalServiceUpdated,
  LocalServiceUnavailable,
  runPrivateLocalWorkerServer,
  type PrivateLocalServiceSelection,
} from "@fungi.computer/truffle/service";
import {
  linearAuthInteraction,
  LocalApiKeyRefusal,
} from "@fungi.computer/truffle/auth";
import {
  hasOnboarding,
  modelLoginMissing,
  runOnboarding,
  runSignInDoor,
  type OnboardingOptions,
} from "./onboarding.js";
import { helpFor } from "./cli-help.js";
import {
  DoorFailure,
  runDoorCommand,
  type DoorRunner,
} from "./door-command.js";
import {
  chooseSubscription,
  type SignInDoor,
  type SubscriptionChoice,
  subscriptionChoices,
} from "./sign-in-choice.js";
import {
  linkCommandHelp,
  runLinkCommand,
  type LinkToApprove,
} from "./link-command.js";
import { runDoctor } from "./doctor.js";
import {
  forgetProjectMcpConnection,
  readProjectMcpConnection,
  saveProjectMcpConnection,
} from "./project-mcp-connection.js";
import {
  applyFolderConnection,
  connectFolderTeam,
  folderTeamLine,
  useFolderEndpoint,
} from "./folder-team.js";
import {
  extensionCommandHelp,
  projectExtensionParts,
  runExtensionCommand,
} from "./extension-command.js";
import { builtinPrograms } from "./builtin-programs.js";
import { programPanes } from "./panes/terminal/index.js";
import {
  localExtensions,
  type LocalExtensions,
} from "@fungi.computer/truffle/extensions";
import { manageLocalExecRules } from "@fungi.computer/truffle/rules";

/** A subfolder command manages its ancestor project, never creates sub/.fungi. */
function permissionsProject(start: string): string {
  for (let current = resolve(start); ; current = dirname(current)) {
    if (
      lstatSync(join(current, ".fungi"), {
        throwIfNoEntry: false,
      })?.isDirectory() ||
      lstatSync(join(current, ".git"), { throwIfNoEntry: false }) !== undefined
    )
      return current;
    if (current === dirname(current)) return resolve(start);
  }
}
import {
  runComputerCommand,
  type ComputerCommandOwners,
} from "./computer-command.js";
import {
  runComputerLifecycleCommand,
  type ComputerLifecycleOwners,
} from "./computer-lifecycle-command.js";
import {
  nativeSshRunner,
  runComputerSshCommand,
  runComputerSshProxyCommand,
  type ComputerSshOwners,
} from "./computer-ssh-command.js";
import {
  nativeFolderArchive,
  runComputerRunCommand,
  type ComputerRunOwners,
} from "./computer-run-command.js";

/** Flags that shape how a chat opens; `fungi resume <id>` takes them too. */
const sessionLaunchOptions = new Set([
  "yolo",
  "full-access",
  "workspace",
  "read-only",
  "fungi-mcp",
  "extension",
]);

const sessionClients = [
  goalClient,
  loopClient,
  almanacClient,
  planClient,
  corralClient,
  questionClient,
  subagentsClient,
];

const fungiVersion = z
  .looseObject({ version: z.string().min(1) })
  .parse(createRequire(import.meta.url)("../package.json")).version;

export type FungiCliIo = Readonly<{
  cwd?: string | undefined;
  stdin?: OneShotRunOptions["stdin"];
  stdout?: OneShotRunOptions["stdout"];
  stderr?: OneShotRunOptions["stdout"];
  signals?: OneShotRunOptions["signals"];
  authModels?: LocalAuthCliOptions["models"];
  /** Override terminal detection for the standalone login surface. */
  interactive?: boolean;
  /** Another fungi screen already showed the banner on this terminal. */
  quiet?: boolean;
  /** The surrounding door owns recovery and entry into chat. */
  authOnly?: boolean;
  /** Reuse the prompt owner when setup opens its sign-in flow. */
  cli?: Cli | undefined;
  /** Distinguish stepping back from interrupting the entire sign-in. */
  signInSignal?: AbortSignal;
}>;

export type TuiAuthCall = LocalAuthCliOptions & {
  method?: string;
  providerId?: string;
  authType?: string;
};

function authOptionsFromIo(
  io: FungiCliIo,
  credentialPath: string,
  configRoot: PrivateLocalConfigRoot,
): TuiAuthCall {
  const options: TuiAuthCall = { credentialPath, configRoot };
  if (io.stdin !== undefined) options.input = io.stdin;
  if (io.stdout !== undefined)
    options.output = new Writable({
      write(chunk: string | Uint8Array, _encoding, callback) {
        io.stdout?.write(chunk);
        callback();
      },
    });
  if (io.signals !== undefined)
    options.signals = {
      once(signal, listener) {
        io.signals?.on(signal, listener);
      },
      removeListener(signal, listener) {
        io.signals?.off(signal, listener);
      },
    };
  if (io.authModels !== undefined) options.models = io.authModels;
  return options;
}

function isInteractiveStream(
  stream: NonNullable<FungiCliIo["stdin"] | FungiCliIo["stdout"]>,
): boolean {
  return "isTTY" in stream && stream.isTTY;
}

/** Closed readers and hung-up terminals cannot receive exit guidance. */
function isClosedCliOutput(
  output: NonNullable<FungiCliIo["stdout"]>,
  cause: unknown,
): boolean {
  return (
    cause instanceof Error &&
    "code" in cause &&
    (cause.code === "EPIPE" ||
      (cause.code === "EIO" && isInteractiveStream(output)))
  );
}

// Node's parseArgs owns argv decoding. These schemas describe only the existing
// command grammar over its decoded strings; dispatch retains its further checks.
const fungiCommandSchema = z.enum([
  "resume",
  "new",
  "sessions",
  "agents",
  "schedules",
  "run",
  "serve",
  "stop",
  "reload",
  "board",
  "update",
  "login",
  "status",
  "account",
  "doctor",
  "logout",
  "computers",
  "computer",
  "vm",
  "extension",
  "permissions",
  "mcp",
  "acp",
  "team",
  "link",
  "help",
]);
type FungiCommand = z.infer<typeof fungiCommandSchema>;

const noFungiPositionals = z.tuple([]);
const vmPort = z
  .string()
  .regex(/^[0-9]{1,5}$/u)
  .transform(Number)
  .pipe(z.number().int().min(1).max(65535));
const optionalFungiPositional = z.tuple([z.string().optional()]);
type FungiArgumentRules = Partial<
  Record<FungiCommand, Readonly<{ schema: z.ZodType; error: string }>>
>;

// These three errors precede --last validation in the existing CLI.
const earlyFungiArgumentRules = {
  help: {
    schema: optionalFungiPositional,
    error: "fungi help accepts at most one command",
  },
  run: {
    schema: optionalFungiPositional,
    error: "fungi run accepts at most one prompt",
  },
  update: {
    schema: noFungiPositionals,
    error: "fungi update does not accept positional arguments",
  },
} satisfies FungiArgumentRules;

const fungiArgumentRules = {
  serve: {
    schema: noFungiPositionals,
    error: "fungi serve does not accept positional arguments",
  },
  computers: {
    schema: z.union([
      noFungiPositionals,
      z.tuple([z.literal("start"), z.string()]),
    ]),
    error: "Usage: fungi computers | fungi computers start <name>",
  },
  computer: {
    schema: z.union([
      z.tuple([z.literal("attach"), z.string(), z.string()]),
      z.tuple([z.literal("status")]),
      z.tuple([z.literal("detach"), z.string()]),
      z.tuple([z.literal("ssh"), z.string()], z.string()),
      z.tuple([z.literal("ssh-proxy"), z.string()]),
      z.tuple([z.literal("run"), z.string()], z.string()),
      z.tuple([z.literal("list")]),
      z.tuple([z.literal("info"), z.string()]),
      z.tuple([z.literal("new")]),
      z.tuple([z.literal("new"), z.string()]),
      z.tuple([z.literal("start"), z.string()]),
      z.tuple([z.literal("stop"), z.string()]),
      z.tuple([z.literal("delete"), z.string()]),
    ]),
    error:
      "Usage: fungi computer list | info <computer> | new [<name>] | start <computer> | stop <computer> | delete <computer> | attach <computer> <folder> | status | detach <computer> | ssh <computer> [-- <ssh args>] | run [--push <folder>] -- <command>",
  },
  vm: {
    schema: z.union([
      noFungiPositionals,
      z.tuple([z.enum(["login", "stop", "rm"])]),
    ]),
    error: "Usage: fungi vm | fungi vm login | stop | rm",
  },
  account: {
    schema: z.union([
      noFungiPositionals,
      z.tuple([z.enum(["teams", "balance"])]),
      z.tuple([z.literal("use-team"), z.string()]),
    ]),
    error:
      "Usage: fungi account [--json] | teams [--json] | use-team <team-id> | balance [--json]",
  },
  extension: {
    schema: z.union([
      z.tuple([z.enum(["add", "remove"]), z.string()]),
      z.tuple([z.literal("list")]),
      z.tuple([
        z.enum(["enable", "disable"]),
        z.enum(["project", "logins"]),
        z.string(),
      ]),
      z.tuple([
        z.enum(["enable", "disable"]),
        z.enum(["agent", "skills"]),
        z.string(),
        z.string().optional(),
      ]),
    ]),
    error: extensionCommandHelp,
  },
  permissions: {
    schema: z.union([
      z.tuple([z.literal("list")]),
      z.tuple([z.literal("remove"), z.string()]),
    ]),
    error: "Usage: fungi permissions list | remove '<json-prefix>'",
  },
  mcp: {
    schema: z.union([
      z.tuple([z.enum(["show", "forget"])]),
      z.tuple([z.literal("use"), z.string()]),
    ]),
    error: "Usage: fungi mcp show | use <url> | forget",
  },
  agents: {
    schema: z.union([
      z.tuple([z.literal("list")]),
      z.tuple([z.enum(["archive", "unarchive"]), z.string()]),
    ]),
    error: agentsCommandHelp,
  },
  schedules: {
    schema: z.union([
      z.tuple([z.literal("list")]),
      z.tuple([z.enum(["pause", "delete"]), z.string(), z.string()]),
    ]),
    error: schedulesCommandHelp,
  },
  login: {
    schema: noFungiPositionals,
    error: "fungi login does not accept positional arguments",
  },
  status: {
    schema: noFungiPositionals,
    error: "fungi status does not accept positional arguments",
  },
  team: {
    schema: optionalFungiPositional,
    error: "Usage: fungi team [handle]",
  },
  link: {
    schema: z.union([
      noFungiPositionals,
      z.tuple([z.enum(["status", "remove"])]),
    ]),
    error: linkCommandHelp,
  },
  logout: {
    schema: noFungiPositionals,
    error: "fungi logout does not accept positional arguments",
  },
} satisfies FungiArgumentRules;

const namedSessionArguments = z.union([
  z.tuple([z.literal("list")]),
  z.tuple([z.enum(["resume", "show", "watch"]), z.string()]),
  z.tuple([z.literal("status"), z.string().optional()]),
]);
const lastSessionArguments = z.tuple([
  z.enum(["resume", "show", "watch", "status"]),
]);
const decimalSessionSelector = z.string().regex(/^[0-9]+$/u);
const listedSessionNumber = z
  .string()
  .regex(/^[1-9][0-9]*$/u)
  .refine((value) => Number.isSafeInteger(Number(value)));

function validateFungiCommandName(
  command: string | undefined,
): FungiCommand | undefined {
  if (command === undefined) return undefined;
  const parsed = fungiCommandSchema.safeParse(command);
  if (!parsed.success) throw new Error(`Unknown fungi command: ${command}`);
  return parsed.data;
}

function validateFungiArguments(
  command: FungiCommand | undefined,
  positionals: readonly string[],
  rules: FungiArgumentRules,
): void {
  const rule = command === undefined ? undefined : rules[command];
  if (rule !== undefined && !rule.schema.safeParse(positionals).success)
    throw new Error(rule.error);
}

function validateFungiSessionArguments(
  positionals: readonly string[],
  last: boolean | undefined,
): void {
  const schema = last ? lastSessionArguments : namedSessionArguments;
  const parsed = schema.safeParse(positionals);
  if (!parsed.success)
    throw new Error(
      "Usage: fungi sessions list | resume <number|session-id|prefix>|--last | show|watch <id>|--last | status [id|--last]",
    );
  const [action, target] = parsed.data;
  if (
    action === "resume" &&
    target !== undefined &&
    decimalSessionSelector.safeParse(target).success &&
    !listedSessionNumber.safeParse(target).success
  )
    throw new Error(
      "Session number must be a positive integer from fungi sessions list",
    );
}

function validateFungiCommand(
  command: string | undefined,
  positionals: readonly string[],
  last: boolean | undefined,
): void {
  const recognized = validateFungiCommandName(command);
  validateFungiArguments(recognized, positionals, earlyFungiArgumentRules);
  if (last && recognized !== "resume" && recognized !== "sessions")
    throw new Error(
      "--last is only valid with fungi resume or fungi sessions resume",
    );
  validateFungiArguments(recognized, positionals, fungiArgumentRules);
  if (recognized === "sessions")
    validateFungiSessionArguments(positionals, last);
}

function validateFungiAuthOptions(
  command: string | undefined,
  values: Readonly<{
    cd?: string | undefined;
    connect?: string | undefined;
    db?: string | undefined;
    agent?: string | undefined;
    session?: string | undefined;
    last?: boolean | undefined;
    listen?: string | undefined;
    model?: string | undefined;
    reasoning?: string | undefined;
    workers?: string | undefined;
    method?: string | undefined;
    "auth-type"?: string | undefined;
  }>,
): void {
  const isAuth =
    command === "login" || command === "status" || command === "logout";
  if (!isAuth) {
    if (values["auth-type"] !== undefined)
      throw new Error("--auth-type is only valid with fungi login");
    if (values.method !== undefined)
      throw new Error("--method is only valid with fungi login");
    return;
  }
  const option = [
    ["--cd", values.cd],
    ["--connect", values.connect],
    ["--db", values.db],
    ["--agent", values.agent],
    ["--session", values.session],
    ["--last", values.last],
    ["--listen", values.listen],
    ["--model", values.model],
    ["--reasoning", values.reasoning],
    ["--workers", values.workers],
  ].find(([, value]) => value !== undefined && value !== false);
  if (option !== undefined)
    throw new Error(`${command} cannot be combined with ${String(option[0])}`);
}

function validateFungiListenerMode(
  command: string | undefined,
  last: boolean | undefined,
  listen: string | undefined,
): void {
  if (
    listen !== undefined &&
    (command === "run" || command === "resume" || last)
  )
    throw new Error("--listen is only valid with a fresh fungi TUI");
}

function validateFungiConnectedMode(
  command: string | undefined,
  last: boolean | undefined,
  options: Readonly<{
    cd: string | undefined;
    connect: string | undefined;
    db: string | undefined;
    agent: string | undefined;
    session: string | undefined;
    listen: string | undefined;
    model: string | undefined;
    provider: string | undefined;
    reasoning: string | undefined;
  }>,
): void {
  if (options.connect === undefined) return;
  if (options.listen !== undefined)
    throw new Error("--connect and --listen cannot be combined");
  const localOptionNames = new Set([
    "cd",
    "db",
    "agent",
    "session",
    "provider",
    "model",
    "reasoning",
  ] as const);
  const hasLocalOption = [...localOptionNames].some(
    (name) => options[name] !== undefined,
  );
  if (hasLocalOption || command === "resume" || last)
    throw new Error(
      "--connect cannot be combined with local project or database options",
    );
}

/** CLI input may be decoded already; the Git helper owns a byte-bounded protocol. */
async function* gitCredentialBytes(input: AsyncIterable<string | Uint8Array>) {
  const encoder = new TextEncoder();
  for await (const chunk of input)
    yield Schema.is(Schema.Uint8Array)(chunk) ? chunk : encoder.encode(chunk);
}

/** Dispatch the installed fungi command without introducing a CLI framework. */
export async function runFungiCli(
  argv: readonly string[],
  io: FungiCliIo = {},
  overrides: Partial<TuiCliDependencies> & {
    browserAvailable?: () => boolean;
    signInFungi?: (
      endpoint: string,
      options: Pick<
        PrivateFungiAccountLoginOptions,
        | "confirmReplace"
        | "chooseTeam"
        | "deferPayer"
        | "openBrowser"
        | "signal"
      >,
    ) => Promise<void>;
    signInFungiDevice?: (
      endpoint: string,
      options: Pick<
        PrivateFungiAccountLoginOptions,
        "confirmReplace" | "chooseTeam" | "deferPayer" | "signal"
      > & {
        showDeviceCode: (code: FungiDeviceCode) => void;
        link?: LinkToApprove;
      },
    ) => Promise<void>;
    signOutFungi?: (
      endpoint?: string,
    ) => Promise<PrivateFungiAccountLogoutResult>;
    computersOwners?: Partial<ComputersCommandOwners>;
    /** The installed-extension owner; tests point it at a disposable home. */
    extensions?: LocalExtensions;
    computerOwners?: Partial<ComputerCommandOwners>;
    computerSshOwners?: Partial<ComputerSshOwners>;
    computerRunOwners?: Partial<ComputerRunOwners>;
    computerLifecycleOwners?: Partial<ComputerLifecycleOwners>;
    vmRunner?: VmRunner;
    doorRunner?: DoorRunner;
    readFungiStatus?: typeof readFungiAccountStatus;
    runAcp?: (options: LocalAcpStdioOptions) => Promise<void>;
    runReleaseUpdate?: typeof import("./update.js").runFungiReleaseUpdate;
    runAuth?: (
      action: "status" | "login" | "logout",
      options?: TuiAuthCall,
    ) => Promise<void>;
  } = {},
  home = homedir(),
): Promise<void> {
  // Doors pass their own flags to the package that owns the command, so they
  // route before Spore's strict option parser sees them.
  const [door, ...doorArguments] = argv;
  if (door === "oyster" || door === "app") {
    const parsed = parseArgs({
      args: doorArguments,
      options: { cd: { type: "string", short: "C" } },
      strict: false,
      allowPositionals: true,
      tokens: true,
    });
    const folder = z.string().optional().parse(parsed.values.cd);
    const consumed = new Set<number>();
    for (const token of parsed.tokens) {
      if (token.kind !== "option" || token.name !== "cd") continue;
      consumed.add(token.index);
      if (!token.inlineValue) consumed.add(token.index + 1);
    }
    await runDoorCommand({
      group: door,
      args: doorArguments.filter((_, index) => !consumed.has(index)),
      cwd: resolveWorkingFolder(io.cwd ?? process.cwd(), folder),
      sporeVersion: fungiVersion,
      stdout: io.stdout ?? process.stdout,
      runner: overrides.doorRunner,
    });
    return;
  }
  const configRoot = capturePrivateLocalConfigRoot(home);
  const credentialPath = configRoot.credentialPath;
  const createServiceManager =
    overrides.createServiceManager ??
    (() => createPrivateLocalServiceManager({ home }));
  const readFungiStatus =
    overrides.readFungiStatus ??
    (() => readFungiAccountStatus({ credentialPath, configRoot }));
  const signOutFungi =
    overrides.signOutFungi ??
    ((endpoint?: string) =>
      signOutFungiAccount(endpoint, { credentialPath, configRoot }));
  const signInFungi: NonNullable<typeof overrides.signInFungi> =
    overrides.signInFungi ??
    ((endpoint, options) =>
      signInFungiAccount(endpoint, { ...options, credentialPath, configRoot }));
  const signInFungiDevice: NonNullable<typeof overrides.signInFungiDevice> =
    overrides.signInFungiDevice ??
    ((endpoint, options) =>
      signInFungiAccountWithDeviceCode(endpoint, {
        ...options,
        configRoot,
        credentialPath,
      }));
  const arguments_ = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "V" },
      // Hidden: installed-launcher identity for Local service replacement.
      "internal-build-id": { type: "boolean" },
      db: { type: "string" },
      yolo: { type: "boolean" },
      "full-access": { type: "boolean" },
      workspace: { type: "boolean" },
      "read-only": { type: "boolean" },
      agent: { type: "string" },
      session: { type: "string" },
      extension: { type: "string", multiple: true },
      "fungi-mcp": { type: "string" },
      "host-label": { type: "string" },
      env: { type: "string", short: "e", multiple: true },
      "secret-env": { type: "string", multiple: true },
      file: { type: "string", multiple: true },
      "setup-file": { type: "string" },
      size: { type: "string" },
      push: { type: "string" },
      hub: { type: "string" },
      device: { type: "boolean" },
      team: { type: "string" },
      yes: { type: "boolean" },
      "whole-team": { type: "boolean" },
      skills: { type: "boolean" },
      "no-skills": { type: "boolean" },
      model: { type: "string", short: "m" },
      provider: { type: "string" },
      "from-file": { type: "string" },
      "auth-type": { type: "string" },
      reasoning: { type: "string" },
      cd: { type: "string", short: "C" },
      last: { type: "boolean" },
      connect: { type: "string" },
      listen: { type: "string" },
      workers: { type: "string" },
      method: { type: "string" },
      errors: { type: "boolean" },
      archived: { type: "boolean" },
      json: { type: "boolean" },
      template: { type: "string" },
      port: { type: "string", multiple: true },
      // Hidden developer option: build fungi from a Botanical checkout.
      "from-source": { type: "string" },
      "allow-downgrade": { type: "boolean" },
    },
    strict: true,
  });
  const invocationRoot = resolveWorkingFolder(
    io.cwd ?? process.cwd(),
    arguments_.values.cd,
  );
  // 'fungi resume <id|prefix>' is 'fungi sessions resume <id|prefix>': the
  // sessions resolver owns named selection, so the picker never opens for it.
  const [firstPositional, ...restPositionals] = arguments_.positionals;
  const namedResume =
    firstPositional === "resume" && restPositionals.length > 0;
  const command = namedResume ? "sessions" : firstPositional;
  const positionals = namedResume
    ? ["resume", ...restPositionals]
    : restPositionals;
  const resumesSession = command === "sessions" && positionals[0] === "resume";
  const stdout = io.stdout ?? process.stdout;
  // Every TUI entry, including named resume, uses the discovery owner's saved
  // content decision and an exact identity. --last can select another Session.
  const tuiDependencies = (
    invocationRoot: string,
  ): Partial<TuiCliDependencies> => ({
    ...overrides,
    createServiceManager,
    onExitWithSession: async (selected) => {
      await overrides.onExitWithSession?.(selected);
      let discovery;
      try {
        discovery = savedConversations(
          await createServiceManager().discover(invocationRoot, {
            startIfMissing: false,
          }),
        );
      } catch (cause) {
        if (cause instanceof LocalServiceUnavailable) return;
        reportFailure("session-exit-guidance", cause);
        return;
      }
      if (
        !discovery.sessions.some(
          (session) =>
            session.databasePath === selected.databasePath &&
            session.sessionId === selected.sessionId,
        )
      )
        return;
      // Sessions are looked up per folder, so name one that is not this one.
      const folder =
        invocationRoot === resolveWorkingFolder(io.cwd ?? process.cwd())
          ? []
          : ["-C", invocationRoot];
      try {
        stdout.write(
          `Reopen with fungi resume ${quote([selected.sessionId, ...folder])}\n`,
        );
      } catch (cause) {
        if (!isClosedCliOutput(stdout, cause)) throw cause;
      }
    },
  });
  const interactiveTerminal = () =>
    !arguments_.values.yes &&
    (io.interactive ??
      (isInteractiveStream(io.stdin ?? process.stdin) &&
        isInteractiveStream(stdout)));
  /** This folder's enabled extension clients and programs; never Agent tools. */
  const projectExtensions = async (
    invocationRoot: string,
    extensions: readonly string[] | undefined,
  ) => {
    const parts = await projectExtensionParts(
      overrides.extensions ?? localExtensions({ home }),
      invocationRoot,
      (error) => {
        process.stderr.write(`Extension: ${error.message}\n`);
      },
    );
    return {
      extensions: [...(extensions ?? []), ...parts.clients],
      paneKinds: programPanes([
        ...builtinPrograms({
          command:
            process.env.FUNGI_LAUNCHER_NODE !== undefined &&
            process.env.FUNGI_LAUNCHER !== undefined
              ? [process.env.FUNGI_LAUNCHER_NODE, process.env.FUNGI_LAUNCHER]
              : [
                  process.execPath,
                  "--config=/dev/null",
                  "--no-env-file",
                  fileURLToPath(import.meta.url),
                ],
          cwd: invocationRoot,
          env: Object.fromEntries(
            Object.entries(process.env).filter(
              (entry): entry is [string, string] => entry[1] !== undefined,
            ),
          ),
        }),
        ...parts.programs,
      ]),
    };
  };
  if (arguments_.values.version) {
    stdout.write(`fungi ${fungiVersion}\n`);
    return;
  }
  if (arguments_.values["internal-build-id"]) {
    stdout.write(`${JSON.stringify(privateLocalServiceVersion())}\n`);
    return;
  }
  if (arguments_.values.help) {
    stdout.write(helpFor(command));
    return;
  }
  if (
    arguments_.values["allow-downgrade"] !== undefined &&
    command !== "update"
  )
    throw new Error("--allow-downgrade is only valid with fungi update");
  for (const flag of ["env", "secret-env", "file", "setup-file"] as const)
    if (
      arguments_.values[flag] !== undefined &&
      (command !== "computer" || positionals[0] !== "new")
    )
      throw new Error(`--${flag} is only valid with fungi computer new`);
  // Team writes, so it upgrades; name a hidden sign-in before that check
  // meets the equally hidden service folder.
  if (command === "team" || command === "link")
    await readFungiSignIn({ credentialPath, configRoot });
  // The internal service branches never enter this dispatch. Git's credential
  // protocol, an explicit stop, help and read-only commands must not upgrade: an
  // Agent in a sandbox cannot read the service folder the upgrade looks at.
  // The updater owns its global idle handoff before any service replacement.
  if (
    command !== "git-credential" &&
    command !== "update" &&
    command !== "stop" &&
    command !== "help" &&
    command !== "status" &&
    command !== "account" &&
    !(command === "mcp" && positionals[0] === "show") &&
    !(command === "sessions" && positionals[0] === "status")
  ) {
    const upgrade = await upgradeLocalHome({
      home,
      spore: fungiVersion,
      newsPath: fileURLToPath(
        new URL("../dist/whats-new.json", import.meta.url),
      ),
      startService: async () => {
        await createServiceManager().start();
      },
      onStartFailure: (cause) => {
        (io.stderr ?? process.stderr).write(
          `${cause instanceof Error ? cause.message : String(cause)}\n`,
        );
      },
    });
    if (upgrade.kind === "upgraded")
      for (const line of formatLocalUpgradeNotice(upgrade.report))
        (io.stderr ?? process.stderr).write(`${line}\n`);
    // Read-only commands retain their own output/error contract. Preserve
    // refused stores when opening a local folder, not when inspecting it.
    if (
      arguments_.values.connect === undefined &&
      (command === undefined ||
        command === "new" ||
        command === "run" ||
        command === "resume" ||
        command === "acp" ||
        command === "serve" ||
        resumesSession ||
        (command === "board" &&
          arguments_.values.json !== true &&
          interactiveTerminal()))
    ) {
      const folderUpgrade = await upgradeLocalFolder(invocationRoot);
      for (const line of formatLocalFolderUpgradeNotice(folderUpgrade))
        (io.stderr ?? process.stderr).write(`${line}\n`);
    }
  }
  const fullAccess =
    arguments_.values.yolo === true ||
    arguments_.values["full-access"] === true;
  if (
    [
      fullAccess,
      arguments_.values.workspace,
      arguments_.values["read-only"],
    ].filter(Boolean).length > 1
  )
    throw new Error("Choose only one of --yolo, --workspace and --read-only");
  const mode: PrivateLocalServiceSelection["mode"] = fullAccess
    ? "full-access"
    : arguments_.values.workspace
      ? "workspace"
      : arguments_.values["read-only"]
        ? "read-only"
        : undefined;
  if (
    mode !== undefined &&
    command !== undefined &&
    !["new", "resume", "run", "vm"].includes(command) &&
    !resumesSession
  )
    throw new Error(
      "Permission mode flags are only valid with fungi, new, resume, run or vm",
    );
  if (command === "git-credential") {
    const [action] = positionals;
    if (
      positionals.length !== 1 ||
      action === undefined ||
      arguments_.values.hub === undefined ||
      arguments_.values.team === undefined ||
      Object.keys(arguments_.values).some(
        (name) => name !== "hub" && name !== "team",
      )
    )
      throw new Error(
        "Usage: fungi git-credential remote|get|store|erase --hub <origin> --team <id>",
      );
    await runTrackerGitCredential({
      action,
      hub: arguments_.values.hub,
      teamId: arguments_.values.team,
      stdin: gitCredentialBytes(io.stdin ?? process.stdin),
      stdout,
    });
    return;
  }
  if (arguments_.values["whole-team"] !== undefined && command !== "link")
    throw new Error("--whole-team is only valid with fungi link");
  if (arguments_.values.team !== undefined && command !== "link")
    throw new Error("--team is only valid with link and git-credential");
  if (
    arguments_.values["from-file"] !== undefined &&
    !(command === "mcp" && positionals[0] === "use")
  )
    throw new Error("--from-file is only valid with mcp use");
  validateFungiCommand(command, positionals, arguments_.values.last);
  if (
    command !== "extension" &&
    (arguments_.values.skills !== undefined ||
      arguments_.values["no-skills"] !== undefined)
  )
    throw new Error(
      "--skills and --no-skills are only valid with fungi extension add",
    );
  if (command === "help") {
    stdout.write(helpFor(positionals[0]));
    return;
  }
  if (
    command !== "vm" &&
    (arguments_.values.template !== undefined ||
      arguments_.values.port !== undefined)
  )
    throw new Error("--template and --port are only valid with fungi vm");
  if (command === "acp") {
    if (positionals[0] === "login") {
      const commandToken = arguments_.tokens.find(
        (token) => token.kind === "positional",
      );
      if (commandToken === undefined)
        throw new Error("ACP login requires a command token");
      const projectArguments = new Set([commandToken.index]);
      for (const token of arguments_.tokens) {
        if (token.kind === "option" && token.name === "cd") {
          projectArguments.add(token.index);
          if (!token.inlineValue) projectArguments.add(token.index + 1);
        }
      }
      await runFungiCli(
        argv.filter((_, index) => !projectArguments.has(index)),
        { ...io, authOnly: true },
        overrides,
        home,
      );
      return;
    }
    if (positionals.length > 0)
      throw new Error(
        "Usage: fungi acp [-C dir] | fungi acp login [login options]",
      );
    for (const name of Object.keys(arguments_.values)) {
      if (name !== "cd")
        throw new Error(`--${name} is not valid with fungi acp`);
    }
    const runAcp =
      overrides.runAcp ??
      (await import("@fungi.computer/truffle/acp-stdio"))
        .runPrivateLocalAcpStdio;
    await runAcp({
      manager: createServiceManager(),
      invocationRoot: invocationRoot,
    });
    return;
  }
  if (command === "vm") {
    const action = z
      .enum(["login", "stop", "rm"])
      .optional()
      .parse(positionals[0]);
    if (
      action !== undefined &&
      (mode !== undefined ||
        arguments_.values.template !== undefined ||
        arguments_.values.port !== undefined)
    )
      throw new Error(
        "Permission mode flags, --port and --template only open the VM",
      );
    const ports = arguments_.values.port?.map((port) => {
      const parsed = vmPort.safeParse(port);
      if (!parsed.success)
        throw new Error(
          `--port takes a port number from 1 to 65535, not ${port}`,
        );
      return parsed.data;
    });
    const code = await runVmCommand(
      {
        action: action ?? "open",
        project: realpathSync(invocationRoot),
        sporeVersion: fungiVersion,
        logDirectory: join(home, ".fungi", "logs"),
        template: arguments_.values.template,
        ports,
        modeFlag: mode === undefined ? undefined : `--${mode}`,
        yes: arguments_.values.yes === true,
        stdout,
        confirm: interactiveTerminal()
          ? (question) => confirm(io, question)
          : undefined,
      },
      overrides.vmRunner ?? nativeVmRunner,
    );
    if (code !== 0) process.exitCode = code;
    return;
  }
  /** Sign in with this machine's browser, or with a device code without one. */
  const signInToFungi = async (
    endpoint: string,
    device: boolean,
    choice: Pick<PrivateFungiAccountLoginOptions, "chooseTeam" | "deferPayer">,
    link?: LinkToApprove,
  ) => {
    const controller = new AbortController();
    const signals = io.signals ?? process;
    const cancel = () => {
      controller.abort();
    };
    signals.on("SIGINT", cancel);
    signals.on("SIGTERM", cancel);
    const loginOptions: Pick<
      PrivateFungiAccountLoginOptions,
      "confirmReplace" | "chooseTeam" | "deferPayer" | "openBrowser" | "signal"
    > = {
      ...choice,
      signal: controller.signal,
      openBrowser: (url) => {
        linearCli.info("Sign in to Fungi");
        linearCli.info(linearCli.link("Open sign-in page", url.href));
        linearCli.literal(url.href);
        linearCli.info("Waiting for the browser… Finish signing in there.");
        launchPlatformBrowser(url, configRoot);
      },
    };
    if (interactiveTerminal())
      loginOptions.confirmReplace = (savedIssuer, nextIssuer) =>
        confirm(
          io,
          `Fungi is logged in to ${savedIssuer}. Log out there and log in to ${nextIssuer}?`,
        );
    try {
      if (device || !(overrides.browserAvailable ?? platformBrowserAvailable)())
        await signInFungiDevice(endpoint, {
          ...loginOptions,
          ...(link !== undefined && { link }),
          showDeviceCode: (code) => {
            linearCli.info(
              device
                ? "Sign in to Fungi from any browser"
                : "No browser available here. Sign in from any device.",
            );
            linearCli.info(
              `Open ${code.verificationUri} where you're signed in to Fungi and enter ${code.userCode}`,
            );
            linearCli.info(
              `The code expires in ${String(Math.round(code.expiresInSeconds / 60))} minutes. Waiting for approval…`,
            );
            if (interactiveTerminal())
              linearCli.info("Ctrl+C to cancel sign-in.");
          },
        });
      else await signInFungi(endpoint, loginOptions);
    } catch (cause) {
      if (controller.signal.aborted)
        throw new DOMException("Fungi sign-in cancelled", "AbortError");
      throw cause;
    } finally {
      signals.off("SIGINT", cancel);
      signals.off("SIGTERM", cancel);
    }
  };
  const chooseInTerminal = (
    teams: readonly FungiAccountTeam[],
    message: string,
  ) =>
    linearAuthInteraction(true, linearCli).prompt({
      type: "select",
      message,
      options: teams.map((team) => ({
        id: team.teamId,
        label: team.name,
        description: team.handle,
      })),
    });
  const hub = arguments_.values.hub;
  const linearInput =
    io.stdin === undefined
      ? process.stdin
      : io.stdin instanceof Readable
        ? io.stdin
        : Readable.from(io.stdin);
  const linearCli =
    io.cli ??
    new Cli({
      brand: "fungi",
      interactive: interactiveTerminal(),
      columns: process.stdout.columns,
      input: linearInput,
      output:
        stdout instanceof Writable
          ? stdout
          : new Writable({
              write(chunk: string | Uint8Array, _encoding, callback) {
                stdout.write(chunk);
                callback();
              },
            }),
    });
  // Every failed/cancelled login replays the same parsed destination and method.
  const loginRetryAdvice = (cancelled = false) => {
    const args = ["fungi", "login"];
    for (const flag of [
      "provider",
      "auth-type",
      "method",
      "hub",
      "fungi-mcp",
    ] as const) {
      const value = arguments_.values[flag];
      if (value !== undefined) args.push(`--${flag}`, value);
    }
    if (arguments_.values.device === true) args.push("--device");
    const command = args
      .map((arg) =>
        /^[A-Za-z0-9_@%+=:,./-]+$/u.test(arg)
          ? arg
          : quoteShellArgument(arg, { shell: "sh", flagProtection: false }),
      )
      .join(" ");
    if (cancelled) linearCli.cancel("Sign-in cancelled. To try again, run:");
    else linearCli.info("To try again, run:");
    linearCli.literal(command);
  };
  const continueAfterLogin = async () => {
    if (interactiveTerminal() && io.authOnly !== true)
      await runFungiCli(["new"], io, overrides, home);
  };
  const signIn: OnboardingOptions["signIn"] = async (
    door,
    cli,
    choices,
    signInSignal,
  ) =>
    runFungiCli(
      await signInArguments(door, cli, choices),
      { ...io, quiet: true, authOnly: true, cli, signInSignal },
      overrides,
      home,
    );
  if (command === "login" && io.quiet !== true && linearCli.interactive)
    linearCli.info("fungi · Sign in");
  if (
    command === "login" &&
    linearCli.interactive &&
    hub === undefined &&
    arguments_.values.provider === undefined &&
    arguments_.values["auth-type"] === undefined &&
    arguments_.values.method === undefined &&
    arguments_.values["fungi-mcp"] === undefined &&
    arguments_.values.device !== true
  ) {
    const subscriptions = await offeredSubscriptions(
      io,
      credentialPath,
      configRoot,
    );
    const outcome = await runSignInDoor({
      cli: linearCli,
      allowSkip: false,
      subscriptions,
      input: linearInput,
      signals: io.signals ?? process,
      signIn,
    });
    if (outcome.kind === "cancelled")
      throw new DOMException(
        "Login cancelled. Run fungi login to try again.",
        "AbortError",
      );
    await continueAfterLogin();
    return;
  }
  if (
    hub !== undefined &&
    (command !== "login" ||
      (arguments_.values.provider !== undefined &&
        arguments_.values.provider !== "fungi") ||
      arguments_.values["fungi-mcp"] !== undefined ||
      arguments_.values.method !== undefined ||
      (arguments_.values["auth-type"] !== undefined &&
        arguments_.values["auth-type"] !== "oauth"))
  )
    throw new Error("--hub is only valid with fungi login --provider fungi");
  const device = arguments_.values.device === true;
  if (device && command !== "login")
    throw new Error("--device is only valid with fungi login");
  if (
    device &&
    ((arguments_.values.provider !== undefined &&
      arguments_.values.provider !== "fungi") ||
      arguments_.values.method !== undefined ||
      arguments_.values["auth-type"] !== undefined)
  )
    throw new Error(
      "fungi login --device signs in to your Fungi account; it cannot be combined with --provider, --method or --auth-type",
    );
  let accountOrigin: string | undefined;
  if (
    command === "login" &&
    arguments_.values["fungi-mcp"] === undefined &&
    (arguments_.values.provider === "fungi" ||
      (arguments_.values.provider === undefined &&
        arguments_.values["auth-type"] === undefined &&
        arguments_.values.method === undefined))
  ) {
    if (
      arguments_.values.method !== undefined ||
      (arguments_.values["auth-type"] !== undefined &&
        arguments_.values["auth-type"] !== "oauth")
    )
      throw new Error("Fungi sign-in uses browser OAuth");
    if (
      !loginAllowed(
        {
          providerId: "fungi",
          method: "subscription",
          host: "local",
          scope: "user",
          source: "builtin",
        },
        subscriptionKillSwitchFrom(process.env.FUNGI_SUBSCRIPTION_KILL),
      )
    )
      throw new Error("Fungi models are paused. Try again later.");
    const target = parseFungiMcpEndpoint(
      hub ?? (await readFungiStatus())?.issuer ?? "https://fungi.computer",
    );
    if (target.pathname !== "/")
      throw new Error("--hub must be a Fungi origin without a path");
    accountOrigin = target.href;
  }
  const endpoint = arguments_.values["fungi-mcp"];
  if (
    endpoint !== undefined &&
    (arguments_.values.connect !== undefined ||
      (command !== undefined &&
        command !== "run" &&
        command !== "resume" &&
        command !== "login" &&
        command !== "logout" &&
        command !== "computers" &&
        command !== "computer" &&
        !resumesSession))
  )
    throw new Error(
      "--fungi-mcp is only valid for a local Session, fungi login, fungi logout or fungi computer or fungi computers",
    );
  if (command === "doctor") {
    if (positionals.length > 0)
      throw new Error("fungi doctor does not accept positional arguments");
    const selected = await readProjectMcpConnection(invocationRoot);
    const passed = await runDoctor({
      localServiceStart: (request) => createServiceManager().start(request),
      models:
        io.authModels ??
        (await openPrivateModels(credentialPath, { configRoot })),
      saved:
        io.authModels === undefined
          ? () => createPrivateCredentialStore(credentialPath).list()
          : () => Promise.resolve([]),
      fungiAccount: readFungiStatus,
      endpoint: selected?.endpoint,
      version: fungiVersion,
      sandbox: () => probeLocalSandbox(invocationRoot, "."),
      machineSignIn: () =>
        readMachineSignInNotice({ credentialPath, configRoot }),
      interactive: interactiveTerminal(),
      inPane: process.env.FUNGI_TUI_PANE === "1",
      write: (message) => stdout.write(message),
    });
    if (!passed)
      throw new Error("Doctor found issues; see the FAIL lines above.");
    return;
  }
  if (
    arguments_.values.extension !== undefined &&
    command !== undefined &&
    command !== "resume" &&
    command !== "new" &&
    !resumesSession
  )
    throw new Error("--extension is only valid with the terminal client");
  if (arguments_.values["from-source"] !== undefined && command !== "update")
    throw new Error("--from-source is only valid with fungi update");
  if (command === "update") {
    if (
      Object.keys(arguments_.values).some(
        (key) =>
          key !== "cd" && key !== "from-source" && key !== "allow-downgrade",
      )
    )
      throw new Error(
        "fungi update accepts only --allow-downgrade or --from-source",
      );
    const notify = (message: string) => {
      linearCli.info(message);
    };
    const source = arguments_.values["from-source"];
    if (source === undefined) {
      if (arguments_.values.cd !== undefined)
        throw new Error("-C is only valid with fungi update --from-source");
      const update =
        overrides.runReleaseUpdate ??
        (await import("./update.js")).runFungiReleaseUpdate;
      await update({
        notify,
        waitForIdle: linearCli.interactive
          ? async (wait) => {
              const work = new AbortController();
              const prompt = new AbortController();
              const waiting = wait(work.signal);
              const cancel = linearCli
                .select({
                  message:
                    "Fungi is updating… Waiting for running turns to finish",
                  options: [{ value: "cancel", label: "Cancel" }],
                  signal: prompt.signal,
                })
                .then(() => {
                  work.abort();
                  return false;
                });
              try {
                return await Promise.race([waiting, cancel]);
              } finally {
                work.abort();
                prompt.abort();
                await Promise.allSettled([waiting, cancel]);
              }
            }
          : undefined,
        allowDowngrade: arguments_.values["allow-downgrade"] === true,
      });
      return;
    }
    if (arguments_.values["allow-downgrade"] === true)
      throw new Error(
        "--allow-downgrade cannot be combined with --from-source",
      );
    const { runFungiSourceUpdate } = await import("./update.js");
    await runFungiSourceUpdate({
      source: resolve(io.cwd ?? process.cwd(), source),
      project: invocationRoot,
      notify,
    });
    return;
  }
  if (command === "board") {
    if (
      positionals.length > 0 ||
      Object.keys(arguments_.values).some(
        (key) => key !== "cd" && key !== "json",
      )
    )
      throw new Error("fungi board accepts only -C <directory> and --json");
    if (arguments_.values.json === true || !interactiveTerminal()) {
      const { renderBoardJson } = await import("./board/json.js");
      const { readBoardRows } = await import("./board/controller.js");
      const root = invocationRoot;
      const rows = await readBoardRows(root, Date.now(), undefined, configRoot);
      if (arguments_.values.json === true)
        stdout.write(`${renderBoardJson(rows, root)}\n`);
      else {
        const { renderBoardText } = await import("./board/text.js");
        stdout.write(renderBoardText(rows));
      }
      if (rows.failure !== undefined) throw new Error(rows.failure);
      return;
    }
    const { runBoardProgram } = await import("./board/program.js");
    await runBoardProgram({
      root: invocationRoot,
      home,
      environment: process.env,
    });
    return;
  }
  if (command === "reload") {
    if (
      positionals.length > 0 ||
      Object.keys(arguments_.values).some((key) => key !== "cd")
    )
      throw new Error("fungi reload accepts only -C <directory>");
    const manager = createServiceManager();
    linearCli.info(await manager.reload(invocationRoot));
    return;
  }
  if (command === "stop") {
    if (positionals.length > 0 || Object.keys(arguments_.values).length > 0)
      throw new Error("fungi stop does not accept arguments or options");
    const manager = createServiceManager();
    const stopped = await manager.stop();
    const ended =
      (stopped.kind === "stopped" || stopped.kind === "killed") &&
      stopped.endedCommands > 0
        ? ` Ended ${String(stopped.endedCommands)} leftover command${stopped.endedCommands === 1 ? "" : "s"} the service had started.`
        : "";
    linearCli.info(
      (stopped.kind === "not-running"
        ? stopped.recordCleaned
          ? "Local service wasn't running; cleaned up its record. Saved Sessions preserved."
          : "Local service wasn't running. Saved Sessions preserved."
        : stopped.kind === "replaced"
          ? "Local service was replaced; left the new service running."
          : stopped.kind === "killed"
            ? "Local service did not stop within 5 seconds, so it was killed. Saved Sessions preserved; interrupted turns resume when the service next starts."
            : "Local service stopped. Saved Sessions preserved.") + ended,
    );
    return;
  }
  if (command === "account") {
    if (Object.keys(arguments_.values).some((key) => key !== "json"))
      throw new Error("fungi account accepts only --json");
    const [action, teamId] = positionals;
    await runFungiAccountCommand(
      action === "use-team" && teamId !== undefined
        ? { action, teamId }
        : {
            action:
              action === "teams" || action === "balance" ? action : "status",
          },
      { json: arguments_.values.json === true, stdout, credentialPath },
    );
    return;
  }
  const applyToRunningService = async (root: string) => {
    const applied = await applyFolderConnection(createServiceManager(), root);
    if (applied)
      stdout.write("Running conversations use it from the next turn.\n");
  };
  if (command === "team") {
    if (Object.keys(arguments_.values).some((key) => key !== "cd"))
      throw new Error("fungi team accepts only -C or --cd");
    const line = await connectFolderTeam({
      root: invocationRoot,
      handle: positionals[0],
      service: createServiceManager(),
      configRoot,
      host: {
        signIn: (issuer, saved) =>
          signInToFungi(issuer, saved.device, { deferPayer: true }),
        pick: interactiveTerminal() ? chooseInTerminal : undefined,
      },
    });
    stdout.write(`${line}\n`);
    return;
  }
  if (command === "link") {
    const allowed = new Set(["cd", "team", "agent", "whole-team", "yes"]);
    if (Object.keys(arguments_.values).some((key) => !allowed.has(key)))
      throw new Error(linkCommandHelp);
    await runLinkCommand({
      positionals,
      team: arguments_.values.team,
      // Every --agent counts; the shared option itself keeps only the last.
      agents: arguments_.tokens.flatMap((token) =>
        token.kind === "option" && token.name === "agent" ? [token.value] : [],
      ),
      wholeTeam: arguments_.values["whole-team"] === true,
      yes: arguments_.values.yes === true,
      root: invocationRoot,
      computer: hostname(),
      links: createServiceManager().links,
      configRoot,
      host: {
        signIn: (issuer, saved) =>
          signInToFungi(issuer, saved.device, { deferPayer: true }),
        pick: interactiveTerminal() ? chooseInTerminal : undefined,
        // Always by a code: a browser sign-in can finish without a click.
        approve: (issuer, link) =>
          signInToFungi(issuer, true, { deferPayer: true }, link),
      },
      cli: interactiveTerminal() ? linearCli : undefined,
      stdout,
    });
    return;
  }
  if (command === "mcp") {
    const invalid = Object.keys(arguments_.values).filter(
      (key) => key !== "cd" && key !== "from-file",
    );
    if (invalid.length > 0)
      throw new Error("fungi mcp accepts only -C or --cd and --from-file -");
    const root = invocationRoot;
    if (positionals[0] === "use" && positionals[1] !== undefined) {
      const fromFile = arguments_.values["from-file"];
      if (fromFile !== undefined && fromFile !== "-")
        throw new Error(
          "Oyster keys must be supplied on stdin with --from-file -",
        );
      if (fromFile === "-")
        await saveOysterMcpKey(
          parseFungiMcpEndpoint(positionals[1]),
          gitCredentialBytes(io.stdin ?? process.stdin),
          { credentialPath },
        );
      const selected = await saveProjectMcpConnection(
        root,
        positionals[1],
        fromFile === "-" ? "oyster-key" : undefined,
      );
      stdout.write(`Team MCP for ${root}: ${selected}\n`);
      await applyToRunningService(root);
    } else if (positionals[0] === "forget") {
      await forgetProjectMcpConnection(root);
      stdout.write(`Forgot Team MCP for ${root}.\n`);
      await applyToRunningService(root);
    } else {
      const selected = await readProjectMcpConnection(root);
      stdout.write(
        selected === undefined
          ? `No Team MCP selected for ${root}.\n`
          : `Team MCP for ${root}: ${selected.endpoint}\n`,
      );
    }
    return;
  }
  if (arguments_.values.archived === true && command !== "agents")
    throw new Error("--archived is only valid with fungi agents list");
  if (command === "agents") {
    const [action, agentId] = positionals;
    const invalid = Object.keys(arguments_.values).filter(
      (key) => key !== "cd" && !(key === "archived" && action === "list"),
    );
    if (
      invalid.length > 0 ||
      (action !== "list" && action !== "archive" && action !== "unarchive")
    )
      throw new Error(agentsCommandHelp);
    await runAgentsCommand({
      action,
      agentId,
      archived: arguments_.values.archived === true,
      invocationRoot: invocationRoot,
      manager: createServiceManager(),
      stdout,
    });
    return;
  }
  if (command === "schedules") {
    const [action, agentId, ref] = positionals;
    const invalid = Object.keys(arguments_.values).filter(
      (key) => key !== "cd" && !(key === "yes" && action === "delete"),
    );
    if (
      invalid.length > 0 ||
      (action !== "list" && action !== "pause" && action !== "delete")
    )
      throw new Error(schedulesCommandHelp);
    await runSchedulesCommand({
      action,
      agentId,
      ref,
      yes: arguments_.values.yes === true,
      confirm: interactiveTerminal()
        ? (question) => confirm(io, question)
        : undefined,
      invocationRoot: invocationRoot,
      manager: createServiceManager(),
      stdout,
    });
    return;
  }
  if (command === "sessions") {
    const action = positionals[0];
    const invalid = Object.keys(arguments_.values).filter(
      (key) =>
        key !== "cd" &&
        key !== "last" &&
        !(
          (action === "resume" && sessionLaunchOptions.has(key)) ||
          ((action === "show" || action === "watch") &&
            (key === "errors" || key === "json")) ||
          (action === "status" && key === "json")
        ),
    );
    if (invalid.length > 0)
      throw new Error(
        "fungi sessions accepts only -C, --last, --errors, or --json as documented",
      );
    const manager = createServiceManager();
    const statusFailure = (cause: unknown): never => {
      if (
        action === "status" &&
        arguments_.values.json === true &&
        cause instanceof LocalServiceUpdated
      )
        stdout.write(
          JSON.stringify({ error: { code: "local_service_updated" } }) + "\n",
        );
      throw cause;
    };
    const allSessions = await manager
      .discover(
        invocationRoot,
        action === "status" ? { startIfMissing: false } : undefined,
      )
      .catch(statusFailure);
    const discovery = savedConversations(allSessions);
    if (
      discovery.problems.length > 0 &&
      !(action === "status" && arguments_.values.json === true)
    )
      stdout.write(
        `Skipped ${String(discovery.problems.length)} unreadable saved conversation(s).\n`,
      );
    if (positionals[0] === "list") {
      if (discovery.sessions.length === 0) {
        stdout.write(`No saved conversations in ${invocationRoot}.\n`);
      } else {
        for (const [index, session] of discovery.sessions.entries()) {
          const label = sessionChoiceDisplay(session);
          stdout.write(
            `${String(index + 1)}. ${displayText(label.title)}  ${session.sessionId}  ${label.when}\n`,
          );
        }
      }
      return;
    }
    if (action === "status") {
      const selector = positionals[1];
      const exact = allSessions.sessions.find(
        (session) => session.sessionId === selector,
      );
      const matches =
        selector === undefined || exact !== undefined
          ? []
          : discovery.sessions.filter((session) =>
              session.sessionId.startsWith(selector),
            );
      if (matches.length > 1)
        throw new Error(
          `Session ID prefix ${selector ?? ""} matches ${String(matches.length)} Sessions; use more characters`,
        );
      const selected =
        selector === undefined ? discovery.sessions[0] : (exact ?? matches[0]);
      if (selected === undefined)
        throw new Error(
          `No Session matching ${selector ?? "--last"}; run fungi sessions list -C ${invocationRoot}`,
        );
      const inspected = await manager
        .inspect(
          {
            invocationRoot,
            sessionId: selected.sessionId,
            databasePath: selected.databasePath,
          },
          { limit: 1, replaceRunning: false },
        )
        .catch(statusFailure);
      try {
        const { renderSessionStatus } = await import("./session-inspection.js");
        stdout.write(
          renderSessionStatus(
            inspected.snapshot,
            selected.updatedAt,
            arguments_.values.json === true,
          ),
        );
      } finally {
        await inspected.close();
      }
      return;
    }
    if (action === "show" || action === "watch") {
      const sessionId = arguments_.values.last
        ? discovery.sessions[0]?.sessionId
        : positionals[1];
      if (sessionId === undefined)
        throw new Error(`No saved conversations in ${invocationRoot}`);
      const selected = (
        arguments_.values.last ? discovery : allSessions
      ).sessions.find((session) => session.sessionId === sessionId);
      if (selected === undefined)
        throw new Error(
          `Unknown Session ${sessionId}; run fungi sessions list -C ${invocationRoot}`,
        );
      const { runSessionInspection } = await import("./session-inspection.js");
      await runSessionInspection({
        inspect: (selection, options) => manager.inspect(selection, options),
        selection: {
          invocationRoot,
          sessionId: selected.sessionId,
          databasePath: selected.databasePath,
        },
        watch: action === "watch",
        errorsOnly: arguments_.values.errors === true,
        json: arguments_.values.json === true,
        signals: io.signals,
        write: (value) => {
          stdout.write(value);
        },
      });
      return;
    }
    const selector = positionals[1];
    const index = arguments_.values.last
      ? 0
      : selector !== undefined && /^[0-9]+$/u.test(selector)
        ? Number(selector) - 1
        : undefined;
    const exact = allSessions.sessions.find(
      (session) => session.sessionId === selector,
    );
    const matches =
      exact === undefined && selector !== undefined && index === undefined
        ? discovery.sessions.filter((session) =>
            session.sessionId.startsWith(selector),
          )
        : [];
    if (matches.length > 1)
      throw new Error(
        `Session ID prefix ${selector ?? ""} matches ${String(matches.length)} Sessions; use more characters or a listed number`,
      );
    const selected =
      index === undefined ? (exact ?? matches[0]) : discovery.sessions[index];
    if (selected === undefined)
      throw new Error(
        discovery.sessions.length === 0
          ? `No saved conversations in ${invocationRoot}`
          : `No Session matching ${selector ?? "--last"}; run fungi sessions list -C ${invocationRoot}`,
      );
    if (endpoint !== undefined)
      await useFolderEndpoint(createServiceManager, invocationRoot, endpoint);
    else await readProjectMcpConnection(invocationRoot);
    const { runTuiCli } = await import("./cli-runtime.js");
    await runTuiCli(
      {
        invocationRoot,
        sessionChoice: selected,
        clients: sessionClients,
        questionExtensionId: questionClient.id,
        ...(await projectExtensions(
          invocationRoot,
          arguments_.values.extension,
        )),
        mode,
      },
      tuiDependencies(invocationRoot),
      home,
    );
    return;
  }
  if (command !== "computer" && arguments_.values["host-label"] !== undefined)
    throw new Error("--host-label is only valid with fungi computer attach");
  // Team Computer commands use --fungi-mcp or the project's saved Team endpoint.
  const teamEndpoint = async (usage: string): Promise<string> => {
    const selected =
      endpoint ?? (await readProjectMcpConnection(invocationRoot))?.endpoint;
    if (selected === undefined)
      throw new Error(
        `This folder has no Team address yet. Run fungi mcp use https://fungi.computer/api/teams/<team ID>/mcp, or pass --fungi-mcp <url> to ${usage}. fungi account teams lists your Team IDs; if you are not signed in, run fungi login first.`,
      );
    return selected;
  };
  if (command === "computers") {
    const selected = await teamEndpoint("fungi computers");
    await runComputersCommand(
      {
        endpoint: selected,
        name: positionals[1],
        cli: linearCli,
        signals: io.signals,
      },
      {
        list: (endpoint, options) =>
          listPrivateTeamComputers(endpoint, { ...options, credentialPath }),
        start: (endpoint, name, options) =>
          startPrivateTeamComputer(endpoint, name, {
            ...options,
            credentialPath,
          }),
        ...overrides.computersOwners,
      },
    );
    return;
  }
  if (command === "extension") {
    const [action, ...rest] = positionals;
    for (const name of Object.keys(arguments_.values))
      if (
        name !== "cd" &&
        !(action === "add" && (name === "skills" || name === "no-skills"))
      )
        throw new Error(
          `--${name} is not valid with fungi extension ${action ?? ""}`.trim(),
        );
    if (
      arguments_.values.skills === true &&
      arguments_.values["no-skills"] === true
    )
      throw new Error("Choose one of --skills and --no-skills");
    if (
      action !== "add" &&
      action !== "list" &&
      action !== "remove" &&
      action !== "enable" &&
      action !== "disable"
    )
      throw new Error(extensionCommandHelp);
    await runExtensionCommand(
      {
        action,
        arguments: rest,
        cwd: invocationRoot,
        stdout,
        skills:
          arguments_.values.skills === true
            ? true
            : arguments_.values["no-skills"] === true
              ? false
              : undefined,
        confirm: interactiveTerminal()
          ? (question) => confirm(io, question, true)
          : undefined,
      },
      overrides.extensions ?? localExtensions({ home }),
    );
    return;
  }
  if (command === "permissions") {
    const [action, value] = positionals;
    for (const name of Object.keys(arguments_.values))
      if (name !== "cd")
        throw new Error(`--${name} is not valid with fungi permissions`);
    const prefix =
      action === "remove"
        ? z
            .array(z.string().min(1))
            .min(1)
            .parse(JSON.parse(value ?? ""))
        : undefined;
    const rules = manageLocalExecRules(
      permissionsProject(invocationRoot),
      home,
      action === "remove" ? "remove" : "list",
      prefix,
    );
    for (const rule of rules) stdout.write(`${JSON.stringify(rule)}\n`);
    return;
  }
  if (arguments_.values.size !== undefined) {
    if (
      command !== "computer" ||
      (positionals[0] !== "new" && positionals[0] !== "run")
    )
      throw new Error(
        "--size is only valid with fungi computer new or fungi computer run",
      );
    if (!["small", "default", "large"].includes(arguments_.values.size))
      throw new Error("--size takes small, default or large");
  }
  if (
    arguments_.values.push !== undefined &&
    (command !== "computer" || positionals[0] !== "run")
  )
    throw new Error("--push is only valid with fungi computer run");
  if (
    command === "computer" &&
    (positionals[0] === "list" ||
      positionals[0] === "info" ||
      positionals[0] === "new" ||
      positionals[0] === "start" ||
      positionals[0] === "stop" ||
      positionals[0] === "delete")
  ) {
    const action = positionals[0];
    const selected = await teamEndpoint(`fungi computer ${action}`);
    const owners: ComputerLifecycleOwners = {
      list: (endpoint, options) =>
        listPrivateTeamComputers(endpoint, { ...options, credentialPath }),
      describe: (endpoint, name, options) =>
        describePrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      create: (endpoint, creation, options) =>
        createPrivateTeamComputer(endpoint, creation, {
          ...options,
          credentialPath,
        }),
      start: (endpoint, name, options) =>
        startPrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      stop: (endpoint, name, options) =>
        stopPrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      remove: (endpoint, name, options) =>
        deletePrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      ...overrides.computerLifecycleOwners,
    };
    await runComputerLifecycleCommand(
      {
        action,
        initialization:
          action === "new"
            ? await readComputerCreateInput({
                cwd: invocationRoot,
                env: arguments_.values.env,
                secrets: arguments_.values["secret-env"],
                files: arguments_.values.file,
                setupFile: arguments_.values["setup-file"],
              })
            : undefined,
        computer: positionals[1],
        size: z
          .enum(["small", "default", "large"])
          .optional()
          .parse(arguments_.values.size),
        endpoint: selected,
        json: arguments_.values.json === true,
        yes: arguments_.values.yes === true,
        confirm: interactiveTerminal()
          ? (question) => confirm(io, question)
          : undefined,
        stdout,
        stderr: { write: (text) => (io.stderr ?? process.stderr).write(text) },
        cli: linearCli,
        signals: io.signals,
      },
      owners,
    );
    return;
  }
  if (command === "computer" && positionals[0] === "run") {
    const selected = await teamEndpoint("fungi computer run");
    const stderr = {
      write: (text: string) => (io.stderr ?? process.stderr).write(text),
    };
    const sshOwners: ComputerSshOwners = {
      start: (endpoint, name, options) =>
        startPrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      mint: (endpoint, computerId, publicKey, options) =>
        mintPrivateComputerSshCertificate(endpoint, computerId, publicKey, {
          ...options,
          credentialPath,
        }),
      pipe: (endpoint, computerId, streams, options) =>
        pipePrivateComputerSsh(endpoint, computerId, streams, {
          ...options,
          credentialPath,
        }),
      runner: nativeSshRunner,
      ...overrides.computerSshOwners,
    };
    const owners: ComputerRunOwners = {
      create: (endpoint, creation, options) =>
        createPrivateTeamComputer(endpoint, creation, {
          ...options,
          credentialPath,
        }),
      start: (endpoint, name, options) =>
        startPrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      remove: (endpoint, confirmed, options) =>
        deletePrivateTeamComputer(endpoint, confirmed, {
          ...options,
          credentialPath,
        }),
      prices: (endpoint, options) =>
        readPrivateComputerPrices(endpoint, { ...options, credentialPath }),
      list: (endpoint) =>
        listPrivateTeamComputers(endpoint, { credentialPath }),
      ssh: (session) =>
        runComputerSshCommand(
          {
            computer: session.computer,
            endpoint: selected,
            sshArguments: session.sshArguments,
            selfCommand: [
              process.execPath,
              process.env.FUNGI_BUNDLED_CLI ?? process.argv[1] ?? "fungi",
            ],
            env: process.env,
            stderr,
            stdin: session.stdin,
            signal: session.signal,
            signals: io.signals,
          },
          sshOwners,
        ),
      archive: nativeFolderArchive,
      now: () => Date.now(),
      ...overrides.computerRunOwners,
    };
    const push = arguments_.values.push;
    const code = await runComputerRunCommand(
      {
        endpoint: selected,
        size: z
          .enum(["small", "default", "large"])
          .optional()
          .parse(arguments_.values.size),
        push:
          push === undefined
            ? undefined
            : resolve(io.cwd ?? process.cwd(), push),
        command: positionals.slice(1),
        stderr,
        signals: io.signals,
      },
      owners,
    );
    if (code !== 0) process.exitCode = code;
    return;
  }
  if (
    command === "computer" &&
    (positionals[0] === "ssh" || positionals[0] === "ssh-proxy")
  ) {
    const selected = await teamEndpoint(`fungi computer ${positionals[0]}`);
    const owners: ComputerSshOwners = {
      start: (endpoint, name, options) =>
        startPrivateTeamComputer(endpoint, name, {
          ...options,
          credentialPath,
        }),
      mint: (endpoint, computerId, publicKey, options) =>
        mintPrivateComputerSshCertificate(endpoint, computerId, publicKey, {
          ...options,
          credentialPath,
        }),
      pipe: (endpoint, computerId, streams, options) =>
        pipePrivateComputerSsh(endpoint, computerId, streams, {
          ...options,
          credentialPath,
        }),
      runner: nativeSshRunner,
      ...overrides.computerSshOwners,
    };
    const stderr = {
      write: (text: string) => (io.stderr ?? process.stderr).write(text),
    };
    const code =
      positionals[0] === "ssh-proxy"
        ? await runComputerSshProxyCommand(
            {
              computerId: z.string().parse(positionals[1]),
              endpoint: selected,
              stdin: io.stdin ?? process.stdin,
              stdout: io.stdout ?? process.stdout,
              stderr,
            },
            owners,
          )
        : await runComputerSshCommand(
            {
              computer: z.string().parse(positionals[1]),
              endpoint: selected,
              sshArguments: positionals.slice(2),
              selfCommand: [
                process.execPath,
                process.env.FUNGI_BUNDLED_CLI ?? process.argv[1] ?? "fungi",
              ],
              env: process.env,
              stderr,
              signals: io.signals,
            },
            owners,
          );
    if (code !== 0) process.exitCode = code;
    return;
  }
  if (command === "computer") {
    const [action, computer, folder] = positionals;
    if (action !== "attach" && action !== "status" && action !== "detach")
      throw new Error("Unknown fungi computer action");
    await runComputerCommand(
      {
        action,
        computer,
        folder:
          folder === undefined
            ? undefined
            : resolve(io.cwd ?? process.cwd(), folder),
        endpoint,
        hostLabel: arguments_.values["host-label"],
        yes: arguments_.values.yes === true,
        stdout,
        signals: io.signals,
        confirm: interactiveTerminal()
          ? (question) => confirm(io, question)
          : undefined,
      },
      {
        attach: (endpoint, input, options) =>
          attachPrivateLocalComputer(endpoint, input, {
            ...options,
            credentialPath,
          }),
        detach: (endpoint, computer, options) =>
          detachPrivateLocalComputer(endpoint, computer, {
            ...options,
            credentialPath,
          }),
        list: (options) =>
          listPrivateLocalComputers({ ...options, credentialPath }),
        run: (endpoint, computer, options) =>
          runPrivateLocalComputer(endpoint, computer, {
            ...options,
            credentialPath,
          }),
        ...overrides.computerOwners,
      },
    );
    return;
  }
  validateFungiAuthOptions(command, arguments_.values);
  if (command === "login" || command === "status" || command === "logout") {
    const signInEndpoint = endpoint ?? accountOrigin;
    if (signInEndpoint !== undefined) {
      if (
        endpoint !== undefined &&
        (arguments_.values.provider !== undefined ||
          arguments_.values["auth-type"] !== undefined ||
          arguments_.values.method !== undefined)
      )
        throw new Error(
          `--fungi-mcp ${command} cannot be combined with provider login options`,
        );
      if (command === "logout") {
        const result = await signOutFungi(signInEndpoint);
        stdout.write(`${result.message}\n`);
        return;
      }
      try {
        await signInToFungi(
          signInEndpoint,
          device,
          interactiveTerminal()
            ? {
                chooseTeam: (teams) =>
                  chooseInTerminal(teams, "Which Team pays for Fungi models?"),
              }
            : {},
        );
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") {
          // Nested setup and TUI interactions retain their cancellation owner.
          if (io.authOnly === true) throw cause;
          stdout.write("\n");
          loginRetryAdvice(true);
          return;
        }
        if (io.authOnly !== true) loginRetryAdvice();
        throw cause;
      }
      stdout.write(
        "Fungi login complete. Models and Team MCP use this account.\n",
      );
      await continueAfterLogin();
      return;
    }
    if (command === "logout" && arguments_.values.provider === "fungi") {
      const result = await signOutFungi();
      stdout.write(`${result.message}\n`);
      return;
    }
    const runAuth =
      overrides.runAuth ??
      (async (action: "status" | "login" | "logout", options) => {
        const { runLocalAuthCli } =
          await import("@fungi.computer/truffle/auth");
        const { method, providerId, authType, ...authOptions } = options ?? {};
        const args: string[] = [action];
        if (providerId !== undefined) args.push("--provider", providerId);
        if (authType !== undefined) args.push("--auth-type", authType);
        if (method !== undefined) args.push("--method", method);
        await runLocalAuthCli(args, authOptions);
      });
    const authCall = authOptionsFromIo(io, credentialPath, configRoot);
    authCall.inPane = process.env.FUNGI_TUI_PANE === "1";
    if (command === "login")
      authCall.interaction = linearAuthInteraction(
        interactiveTerminal(),
        linearCli,
      );
    if (arguments_.values.provider !== undefined)
      authCall.providerId = arguments_.values.provider;
    if (arguments_.values["auth-type"] !== undefined)
      authCall.authType = arguments_.values["auth-type"];
    if (arguments_.values.method !== undefined)
      authCall.method = arguments_.values.method;
    try {
      if (
        command === "status" &&
        (authCall.providerId === undefined || authCall.providerId === "fungi")
      ) {
        const login = await readFungiStatus();
        const loginCommand = authCall.inPane ? "/login" : "fungi login";
        stdout.write(
          login === undefined
            ? authCall.inPane
              ? "Fungi: not signed in. Use /login.\n"
              : "Fungi account: not signed in. Run fungi login.\n"
            : `Fungi account: ${parseFungiMcpEndpoint(login.issuer).host} · ${login.team === undefined ? `no Team chosen; use ${loginCommand}${authCall.inPane ? "" : " --provider fungi"}` : `${login.team.name} (${login.team.handle})`}\n`,
        );
        stdout.write(
          `${await folderTeamLine({
            root: invocationRoot,
            command: authCall.inPane ? "/team" : "fungi team",
            configRoot,
            service: createServiceManager(),
          })}\n`,
        );
      }
      if (
        command === "login" &&
        authCall.providerId === undefined &&
        linearCli.interactive
      ) {
        const { chooseLoginProvider } =
          await import("./login-provider-picker.js");
        const models =
          authCall.models ??
          (await openPrivateModels(credentialPath, { configRoot }));
        authCall.models = models;
        for (;;) {
          authCall.providerId = await chooseLoginProvider(
            linearCli,
            models,
            io.signals,
            authCall.authType === "oauth" || authCall.authType === "api_key"
              ? authCall.authType
              : undefined,
          );
          try {
            await runAuth(command, authCall);
            break;
          } catch (cause) {
            // Esc at the key field backs up one step. The picker itself is outside
            // this catch so its Esc returns to the method menu.
            if (
              authCall.authType !== "api_key" ||
              io.signInSignal?.aborted !== false ||
              !(cause instanceof Error && cause.name === "AbortError")
            )
              throw cause;
          }
        }
      } else await runAuth(command, authCall);
    } catch (cause) {
      if (
        command === "login" &&
        io.authOnly !== true &&
        (!(cause instanceof Error && cause.name === "AbortError") ||
          authCall.providerId === undefined)
      )
        loginRetryAdvice();
      throw cause;
    }
    if (command === "login") await continueAfterLogin();
    return;
  }
  const { parseReasoning } = await import("./reasoning-option.js");
  const reasoning = parseReasoning(arguments_.values.reasoning);
  if (command === "serve") {
    if (
      arguments_.values.workers === undefined ||
      arguments_.values.listen === undefined
    )
      throw new Error("fungi serve requires --workers and --listen");
    if (
      arguments_.values.connect !== undefined ||
      arguments_.values.last ||
      arguments_.values.db !== undefined ||
      arguments_.values.agent !== undefined ||
      arguments_.values.session !== undefined ||
      arguments_.values.provider !== undefined ||
      arguments_.values.model !== undefined ||
      arguments_.values.reasoning !== undefined ||
      arguments_.values.cd !== undefined
    )
      throw new Error(
        "fungi serve cannot be combined with client or local owner options",
      );
    await runPrivateLocalWorkerServer(
      arguments_.values.workers,
      arguments_.values.listen,
      {
        cwd: io.cwd ?? process.cwd(),
        home,
        stdout: io.stdout,
        signals: io.signals,
      },
    );
    return;
  }
  if (arguments_.values.workers !== undefined)
    throw new Error("--workers is only valid with fungi serve");
  validateFungiConnectionOptions(command, arguments_.values.last, {
    cd: arguments_.values.cd,
    connect: arguments_.values.connect,
    db: arguments_.values.db,
    agent: arguments_.values.agent,
    session: arguments_.values.session,
    listen: arguments_.values.listen,
    provider: arguments_.values.provider,
    model: arguments_.values.model,
    reasoning,
  });
  // The service reads the folder's file itself; name a broken one here.
  if (endpoint === undefined) await readProjectMcpConnection(invocationRoot);
  const common = {
    invocationRoot,
    databasePath: arguments_.values.db,
    mode,
    providerId: arguments_.values.provider,
    modelId: arguments_.values.model,
    reasoning,
  };
  const models = async () =>
    io.authModels ?? (await openPrivateModels(credentialPath, { configRoot }));
  if (
    command === undefined &&
    arguments_.values.connect === undefined &&
    arguments_.values.listen === undefined &&
    (await modelLoginMissing(await models(), arguments_.values.provider)) &&
    !(await hasOnboarding())
  ) {
    const start = await runOnboarding({
      signals: io.signals ?? process,
      interactive: interactiveTerminal(),
      yes: arguments_.values.yes ?? false,
      input: linearInput,
      write: (message) => stdout.write(message),
      subscriptions: await offeredSubscriptions(io, credentialPath, configRoot),
      signIn,
    });
    if (!start) return;
  }
  if ((command === undefined || command === "new") && !interactiveTerminal()) {
    stdout.write(
      "A terminal is needed for the agent UI. Use fungi run <prompt> for automation.\n",
    );
    return;
  }
  if (endpoint !== undefined)
    await useFolderEndpoint(createServiceManager, invocationRoot, endpoint);
  if (command === "run") {
    const { runOneShotCli } = await import("./one-shot-cli.js");
    await runOneShotCli(
      {
        ...common,
        agentId: arguments_.values.agent,
        sessionId: arguments_.values.session,
        prompt: positionals[0],
        stdin: io.stdin,
        stdout: io.stdout,
        stderr: io.stderr,
        signals: io.signals,
        connect: arguments_.values.connect,
      },
      { ...overrides, createServiceManager },
    );
  } else {
    if (command === "resume" && arguments_.values.connect === undefined) {
      const manager = createServiceManager();
      const { sessions, problems } = savedConversations(
        await manager.discover(invocationRoot),
      );
      if (sessions.length === 0 && problems.length > 0) {
        linearCli.message(discoveryProblemMessage(problems));
        return;
      }
      if (sessions.length === 0) {
        const parent = dirname(invocationRoot);
        const folder =
          parent === invocationRoot
            ? invocationRoot
            : join("…", basename(parent), basename(invocationRoot));
        linearCli.message(
          `No saved conversations in ${displayText(folder)} yet.\nRun fungi to start one.`,
        );
        return;
      }
    }
    const { runTuiCli } = await import("./cli-runtime.js");
    await runTuiCli(
      {
        ...common,
        ...(await projectExtensions(
          invocationRoot,
          arguments_.values.extension,
        )),
        clients: sessionClients,
        questionExtensionId: questionClient.id,
        resume: command === "resume",
        entry:
          command === "new"
            ? "new"
            : command === undefined &&
                arguments_.values.connect === undefined &&
                arguments_.values.listen === undefined
              ? "landing"
              : undefined,
        last: arguments_.values.last,
        connect: arguments_.values.connect,
        listen: arguments_.values.listen,
      },
      tuiDependencies(invocationRoot),
      home,
    );
  }
}

/** The subscription sign-ins Local offers, from the same registry as /login. */
async function offeredSubscriptions(
  io: FungiCliIo,
  credentialPath: string,
  configRoot: PrivateLocalConfigRoot,
): Promise<readonly SubscriptionChoice[]> {
  const models =
    io.authModels ?? (await openPrivateModels(credentialPath, { configRoot }));
  return subscriptionChoices(localLoginProviders(models.getProviders()));
}

/** The `fungi login` arguments for one sign-in door. */
async function signInArguments(
  door: SignInDoor,
  cli: Pick<Cli, "select">,
  subscriptions: readonly SubscriptionChoice[],
): Promise<string[]> {
  if (door === "fungi") return ["login", "--provider", "fungi"];
  if (door === "api_key") return ["login", "--auth-type", "api_key"];
  const provider = await chooseSubscription(cli, subscriptions);
  if (provider === undefined)
    throw new DOMException(
      "Login cancelled. Run fungi login to try again.",
      "AbortError",
    );
  return ["login", "--provider", provider, "--auth-type", "oauth"];
}

/** Ask one yes/no question on the command's own terminal streams. */
async function confirm(
  io: FungiCliIo,
  question: string,
  initialValue = false,
): Promise<boolean> {
  const cli = new Cli({
    brand: "fungi",
    interactive: true,
    input: io.stdin === undefined ? process.stdin : Readable.from(io.stdin),
    output: new Writable({
      write(chunk: string | Uint8Array, _encoding, callback) {
        (io.stdout ?? process.stdout).write(chunk);
        callback();
      },
    }),
  });
  const answer = await cli.confirm({ message: question, initialValue });
  return !isCancel(answer) && answer;
}

function validateFungiConnectionOptions(
  command: string | undefined,
  last: boolean | undefined,
  options: Readonly<{
    cd: string | undefined;
    connect: string | undefined;
    db: string | undefined;
    agent: string | undefined;
    session: string | undefined;
    listen: string | undefined;
    provider: string | undefined;
    model: string | undefined;
    reasoning: string | undefined;
  }>,
): void {
  if (options.agent !== undefined) {
    if (command !== "run")
      throw new Error("--agent is only valid with fungi run");
    if (options.db !== undefined)
      throw new Error("--agent and --db cannot be combined");
  }
  if (options.session !== undefined && command !== "run")
    throw new Error("--session is only valid with fungi run");
  validateFungiListenerMode(command, last, options.listen);
  validateFungiConnectedMode(command, last, options);
}

/** The single `fungi:` line a failed command prints, never a stack. */
export function fungiCliFailureLine(cause: unknown): string {
  const message =
    cause instanceof Error ? userFacingCause(cause.message) : "Command failed";
  const guidance =
    cause instanceof LocalApiKeyRefusal
      ? `${message} Run fungi login.`
      : message;
  return `fungi: ${message.startsWith("No signed-in model provider is available.") ? "No model connected. Run fungi login." : guidance}\n`;
}

if (import.meta.main) {
  // Let this command turn settle before honoring a closed reader: a real
  // failure still sets its exit status, and a long-lived writer still stops.
  // Hung-up terminals report EIO; regular output errors still fail.
  process.stdout.on("error", (cause: NodeJS.ErrnoException) => {
    if (isClosedCliOutput(process.stdout, cause)) {
      setImmediate(() => process.exit(process.exitCode ?? 0));
      return;
    }
    throw cause;
  });
  // Source launches and internal-service starts have the same release source
  // as the npm launcher; Local must never read the TUI source manifest.
  process.env.FUNGI_SPORE_VERSION = fungiVersion;
  try {
    if (process.argv[2] === "--internal-update-status") {
      const { createPrivateLocalServiceManager } =
        await import("@fungi.computer/truffle/service");
      process.stdout.write(
        JSON.stringify(
          await createPrivateLocalServiceManager().prepareUpdate(),
        ) + "\n",
      );
    } else if (process.argv[2] === "--internal-service-restart") {
      const { createPrivateLocalServiceManager } =
        await import("@fungi.computer/truffle/service");
      const { restartUpdatedFungiService, UpdateWaitingForIdle } =
        await import("./update.js");
      try {
        await restartUpdatedFungiService(createPrivateLocalServiceManager());
      } catch (cause) {
        if (!(cause instanceof UpdateWaitingForIdle)) throw cause;
        process.stdout.write(JSON.stringify({ kind: "busy" }) + "\n");
        process.exitCode = 3;
      }
    } else if (process.argv[2] === "--internal-service") {
      const { runPrivateLocalServiceProcess } =
        await import("@fungi.computer/truffle/service-process");
      const directory = process.argv[3];
      if (directory === undefined)
        throw new Error("Local service requires its private directory");
      await runPrivateLocalServiceProcess(directory, {
        configRoot: capturePrivateLocalConfigRoot(),
      });
    } else {
      await runFungiCli(process.argv.slice(2), { cwd: process.cwd() });
    }
  } catch (cause) {
    if (cause instanceof DoorFailure)
      new Cli({ brand: "fungi", output: process.stderr }).problem(
        cause.message,
        cause.next,
      );
    else process.stderr.write(fungiCliFailureLine(cause));
    process.exitCode = 1;
  }
}
