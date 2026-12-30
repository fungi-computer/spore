import {
  countPrivateTeamComputers,
  fungiMcpTeamEndpoint,
  FungiSignInRequiredError,
  readFungiAccountStatus,
  readFungiAccountTeams,
  readFungiSignIn,
  switchFungiAccountTeam,
  type FungiAccountTeam,
  type PrivateLocalConfigRoot,
} from "@fungi.computer/truffle";
import type { PrivateLocalServiceManager } from "@fungi.computer/truffle/service";
import {
  readProjectMcpConnection,
  saveProjectMcpConnection,
} from "./project-mcp-connection.js";

export type FolderService = Pick<PrivateLocalServiceManager, "folderTeams">;

const reason = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/**
 * Give the folder's open Agents the saved Team, from their next turn; true
 * when there was one. Extensions and PATH stay as they are.
 */
export async function applyFolderConnection(
  service: FolderService,
  root: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const open = await service.folderTeams(root, { apply: true, signal });
    return open.length > 0;
  } catch (cause) {
    throw new Error(`Saved, not applied: ${reason(cause)}`, { cause });
  }
}

/** `--fungi-mcp` on a Session: the file is saved and applied before it opens. */
export async function useFolderEndpoint(
  service: () => FolderService,
  root: string,
  endpoint: string,
): Promise<void> {
  await saveProjectMcpConnection(root, endpoint);
  // Even an unchanged file is applied: an earlier apply may have been refused.
  await applyFolderConnection(service(), root);
}

export type FolderTeamHost = Readonly<{
  /**
   * The ordinary Fungi sign-in, by device code when that is how this machine
   * signed in. It names no payer: that waits for the Team to answer.
   */
  signIn: (issuer: string, saved: { device: boolean }) => Promise<void>;
  /** Absent when there is no person to ask. */
  pick?:
    | ((teams: readonly FungiAccountTeam[], message: string) => Promise<string>)
    | undefined;
}>;

const teamList = (teams: readonly FungiAccountTeam[]) =>
  teams.map((team) => team.handle).join(", ");

function namedTeam(
  teams: readonly FungiAccountTeam[],
  handle: string,
): FungiAccountTeam {
  const team = teams.find(
    (candidate) => candidate.handle === handle || candidate.teamId === handle,
  );
  if (team === undefined)
    throw new Error(
      `You have no Team ${handle}. Your Teams: ${teamList(teams)}.`,
    );
  return team;
}

async function chooseTeam(
  teams: readonly FungiAccountTeam[],
  handle: string | undefined,
  pick: FolderTeamHost["pick"],
  message: string,
  command: string,
): Promise<string> {
  if (handle !== undefined) return namedTeam(teams, handle).teamId;
  const [only] = teams;
  if (teams.length === 1 && only !== undefined) return only.teamId;
  if (pick === undefined)
    throw new Error(
      `You are in several Teams. Run ${command} <handle> with one of: ${teamList(teams)}.`,
    );
  return pick(teams, message);
}

const noPayer = "No Team pays for models yet. Run fungi team to choose one.";

/**
 * The one action behind `fungi team` and `/team`: sign in if needed, choose a
 * Team, save it for the folder, apply it and prove it with one Team call.
 */
export async function connectFolderTeam(
  input: Parameters<typeof signInAndConnect>[0],
): Promise<string> {
  try {
    return await signInAndConnect(input);
  } catch (cause) {
    const account = await readFungiAccountStatus({
      configRoot: input.configRoot,
      credentialPath: input.configRoot.credentialPath,
    });
    // Signed in with nobody paying: every way out says so.
    if (account === undefined || account.team !== undefined) throw cause;
    throw new Error(`${reason(cause)}\n${noPayer}`, { cause });
  }
}

/** Sign in if needed, then the Team a person names or picks, and its Hub. */
export async function signInAndChooseTeam(input: {
  handle: string | undefined;
  host: FolderTeamHost;
  configRoot: PrivateLocalConfigRoot;
  signal?: AbortSignal | undefined;
  /** What to ask when there are several Teams. */
  question: (hasPayer: boolean) => string;
  /** The command that takes a Team's handle where nobody can be asked. */
  command: string;
}) {
  const { configRoot, handle, host, signal } = input;
  const account = {
    configRoot,
    credentialPath: configRoot.credentialPath,
  };
  const call = signal === undefined ? account : { ...account, signal };
  let signIn = await readFungiSignIn(account);
  const signInNow = async () => {
    await host.signIn(signIn.issuer ?? "https://fungi.computer", signIn);
    signIn = await readFungiSignIn(account);
  };
  if (!signIn.current) await signInNow();
  let teams: readonly FungiAccountTeam[];
  try {
    teams = (await readFungiAccountTeams(call)).teams;
  } catch (cause) {
    if (!(cause instanceof FungiSignInRequiredError)) throw cause;
    await signInNow();
    teams = (await readFungiAccountTeams(call)).teams;
  }
  const issuer = signIn.issuer;
  if (issuer === undefined) throw new Error("Fungi sign-in was not saved");
  if (teams.length === 0)
    throw new Error(`Create or join a Team at ${issuer}, then run this again.`);
  const payer = (await readFungiAccountStatus(account))?.team;
  const teamId = await chooseTeam(
    teams,
    handle,
    host.pick,
    input.question(payer !== undefined),
    input.command,
  );
  const team = teams.find((candidate) => candidate.teamId === teamId);
  if (team === undefined) throw new Error("Choose a current Team");
  signal?.throwIfAborted();
  return { team, issuer, payer, call };
}

async function signInAndConnect(input: {
  root: string;
  handle?: string | undefined;
  service: FolderService;
  host: FolderTeamHost;
  configRoot: PrivateLocalConfigRoot;
  signal?: AbortSignal | undefined;
}): Promise<string> {
  const { root, signal } = input;
  const { team, issuer, payer, call } = await signInAndChooseTeam({
    handle: input.handle,
    host: input.host,
    configRoot: input.configRoot,
    signal,
    question: (hasPayer) =>
      hasPayer
        ? "Connect this folder to which Team?"
        : "Connect this folder to which Team? It will also pay for Fungi models.",
    command: "fungi team",
  });
  const endpoint = await saveProjectMcpConnection(
    root,
    new URL(`/api/teams/${encodeURIComponent(team.teamId)}/mcp`, issuer).href,
  );
  let computers: number;
  try {
    await applyFolderConnection(input.service, root, signal);
    computers = await countPrivateTeamComputers(endpoint, call).catch(
      (cause: unknown) => {
        throw new Error(
          `Saved ${team.name}, but it did not answer: ${reason(cause)}`,
          { cause },
        );
      },
    );
  } catch (cause) {
    if (payer === undefined) throw cause;
    throw new Error(`${reason(cause)}\n${payer.name} still pays for models.`, {
      cause,
    });
  }
  if (payer === undefined)
    await switchFungiAccountTeam(team.teamId, call).catch((cause: unknown) => {
      throw new Error(
        `This folder is connected to ${team.name}, but the payer was not saved: ${reason(cause)}`,
        { cause },
      );
    });
  return `Connected to ${team.name}. ${String(computers)} Computer${computers === 1 ? "" : "s"}. ${(payer ?? team).name} pays for models.`;
}

/** The saved file's half of the status line: who it names, and whether it answers. */
async function savedTeamState(
  selected: Awaited<ReturnType<typeof readProjectMcpConnection>>,
  command: string,
  configRoot: PrivateLocalConfigRoot,
): Promise<string> {
  const notConnected = `not connected, run ${command}`;
  if (selected === undefined) return notConnected;
  const endpoint = new URL(selected.endpoint);
  if (selected.authentication === "oyster-key")
    return `Oyster at ${endpoint.host}`;
  const account = { configRoot, credentialPath: configRoot.credentialPath };
  const { issuer } = await readFungiSignIn(account);
  if (issuer !== endpoint.origin) return notConnected;
  let teamId: string;
  try {
    ({ teamId } = fungiMcpTeamEndpoint(endpoint));
  } catch (cause) {
    return `${notConnected} (${reason(cause)})`;
  }
  let teams: readonly FungiAccountTeam[];
  try {
    teams = (await readFungiAccountTeams(account)).teams;
  } catch (cause) {
    return cause instanceof FungiSignInRequiredError
      ? notConnected
      : "can't check, offline";
  }
  const team = teams.find((candidate) => candidate.teamId === teamId);
  return team === undefined ? notConnected : `${team.name} · connected`;
}

/** The `fungi status` line about this folder's Team. */
export async function folderTeamLine(input: {
  root: string;
  command: string;
  configRoot: PrivateLocalConfigRoot;
  service: FolderService;
}): Promise<string> {
  const selected = await readProjectMcpConnection(input.root);
  const line = `This folder: ${await savedTeamState(selected, input.command, input.configRoot)}`;
  const saved = selected === undefined ? null : new URL(selected.endpoint).href;
  let open: readonly (string | null)[];
  try {
    open = await input.service.folderTeams(input.root, { apply: false });
  } catch (cause) {
    return `${line} (the running service did not answer: ${reason(cause)})`;
  }
  if (open.every((team) => team === saved)) return line;
  // An open Agent still holds another Team than the file names.
  return `${line.replace(/ · connected$/u, "")} · saved, not applied yet`;
}
