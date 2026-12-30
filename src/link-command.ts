import { setTimeout as delay } from "node:timers/promises";
import {
  readFungiAccountTeams,
  type signInFungiAccountWithDeviceCode,
  type PrivateLocalConfigRoot,
} from "@fungi.computer/truffle";
import type {
  PrivateLocalLink,
  PrivateLocalLinks,
  PrivateLocalServiceManager,
} from "@fungi.computer/truffle/service";
import { isCancel, type Cli } from "@fungi.computer/lantern";
import { signInAndChooseTeam, type FolderTeamHost } from "./folder-team.js";
import { displayText } from "./shell/display-text.js";

export const linkCommandHelp = `Usage: fungi link [--team <handle>] [--agent <id>]... [--whole-team] [--yes]
       fungi link status
       fungi link remove [--team <handle>] [--yes]

Link Agents of this folder to a Team, so you can send them work from your other
linked computers and from the Team's Agents, and they can send work back. You
choose the Agents; none is chosen for you. fungi link says what linking allows
before it asks you to agree.

Only work you asked for reaches this computer, from a conversation where nobody
else wrote. --whole-team lets every member of the Team send work too. Work that
began with somebody outside the Team never comes here. A linked Agent does its
work here, in its own folder and permission mode, and the answer goes back by
itself. Work for a computer that is off waits up to seven days.

Read only is not a limit on the whole folder. Linked work can pass to any Agent
in this folder, even one you did not link, at its own mode. A Full access Agent
can run commands without a sandbox. With --whole-team, such an Agent doing
another member's work can start a terminal client signed in as you, reaching
your personal linked computers too. Answers you asked for can start a turn here
even when other people shaped them.

Every new link shows a code. Open it in a browser where you are signed in to
Fungi: the page names this computer, the Team, the Agents with their permission
mode, and who may send work. Your approval counts once, for exactly that, and
may remain usable for up to 20 minutes. An
Agent cannot make a link by itself. If a linked Agent gets a wider permission
mode later, it takes no work until you link it again.

status shows the linked Agents, whether this computer is connected, and which
Agents they can send work to. remove ends the link on Fungi and here.
Removing the link does not sign the terminal out. Run fungi logout or revoke
that terminal in Connected logins in your account to sign it out too.

      --team <handle>            The Team, when you are in several
      --agent <id>               An Agent to link, from fungi agents list
                                 (repeatable)
      --whole-team               Take work from every member, not only yours
      --yes                      Agree without being asked in the terminal.
                                 Needed, with --agent, where there is none
  -C, --cd <path>                Project folder (default: current folder)
`;

type LinkableAgent = PrivateLocalLinks["agents"][number];
/** What the Hub's page shows, and all that the approval then allows. */
export type LinkToApprove = NonNullable<
  Parameters<typeof signInFungiAccountWithDeviceCode>[1]["link"]
>;

export type LinkCommandInput = Readonly<{
  positionals: readonly string[];
  team: string | undefined;
  agents: readonly string[];
  /** Said on purpose; `yes` alone never opens a computer to other members. */
  wholeTeam: boolean;
  yes: boolean;
  root: string;
  /** What the Team sees this computer as. */
  computer: string;
  links: PrivateLocalServiceManager["links"];
  configRoot: PrivateLocalConfigRoot;
  host: FolderTeamHost & {
    /** Sign in again by a code a person approves on the Hub, never silently. */
    approve: (issuer: string, link: LinkToApprove) => Promise<void>;
  };
  /** Absent where there is no person to ask. */
  cli: Pick<Cli, "select" | "confirm"> | undefined;
  stdout: Readonly<{ write: (text: string) => void }>;
  /** How long to wait for the first connection; tests shorten it. */
  connectMs?: number;
}>;

const modeNames = {
  "read-only": "Read only",
  workspace: "Workspace",
  "full-access": "Full access",
} satisfies Record<LinkableAgent["mode"], string>;

const names = (agents: readonly Readonly<{ name: string }>[]) =>
  agents.map(({ name }) => displayText(name)).join(", ");

const cancelled = () => new DOMException("Nothing was changed.", "AbortError");

/** The Agents named on the command line, by id or by a name only one has. */
function namedAgents(
  agents: readonly LinkableAgent[],
  named: readonly string[],
): LinkableAgent[] {
  const chosen = named.map((wanted) => {
    const matches = agents.filter(
      ({ agentId, name }) => agentId === wanted || name === wanted,
    );
    const [agent] = matches;
    if (agent === undefined || matches.length > 1)
      throw new Error(
        `${agent === undefined ? "This folder has no Agent" : "Several Agents here are called"} ${displayText(wanted)}. Its Agents: ${agents.map(({ agentId, name }) => `${agentId} (${displayText(name)})`).join(", ")}.`,
      );
    return agent;
  });
  return [...new Set(chosen)];
}

async function askAgents(
  agents: readonly LinkableAgent[],
  cli: Pick<Cli, "select">,
  team: string,
): Promise<LinkableAgent[]> {
  const chosen = new Set<LinkableAgent>();
  for (;;) {
    const answer = await cli.select<LinkableAgent | "done">({
      message:
        chosen.size === 0
          ? `Which Agents may ${team} reach? None is chosen.`
          : `Chosen: ${names([...chosen])}`,
      options: [
        ...agents.map((agent) => ({
          value: agent,
          label: `${chosen.has(agent) ? "[x]" : "[ ]"} ${displayText(agent.name)}`,
          hint: modeNames[agent.mode],
        })),
        { value: "done", label: "Done" },
      ],
    });
    if (isCancel(answer)) throw cancelled();
    if (answer === "done") return agents.filter((agent) => chosen.has(agent));
    if (!chosen.delete(answer)) chosen.add(answer);
  }
}

/** Who may send, in one sentence; the Hub and this computer both enforce it. */
const whoMaySend = (openToTeam: boolean, team: string) =>
  openToTeam
    ? `Every member of ${team} can send them work, through any Agent of the Team. You are not asked first.`
    : `Only you can send them work, from a conversation where nobody else wrote.`;

const neverVisitors =
  "Work that began with somebody outside the Team never comes here.";

/** Ask who may send; the answer that is already marked keeps it personal. */
async function askWholeTeam(
  cli: Pick<Cli, "select">,
  team: string,
): Promise<boolean> {
  const answer = await cli.select<"me" | "team">({
    message: "Who may send work to this computer?",
    options: [
      { value: "me", label: "Only me" },
      { value: "team", label: `Every member of ${team}` },
    ],
    initialValue: "me",
  });
  if (isCancel(answer)) throw cancelled();
  return answer === "team";
}

/** Exactly what the Hub admits once these Agents are linked. */
function whatLinkingAllows(
  chosen: readonly LinkableAgent[],
  team: string,
  openToTeam: boolean,
  input: Pick<LinkCommandInput, "computer" | "root">,
): string {
  const full = chosen.some(({ mode }) => mode === "full-access");
  return [
    `Linking to ${team} from ${displayText(input.computer)}, ${input.root}:`,
    ...chosen.map(
      ({ name, mode }) => `  ${displayText(name)} · ${modeNames[mode]}`,
    ),
    "",
    whoMaySend(openToTeam, team),
    neverVisitors,
    `They do that work on this computer, in their own folder and permission mode.${full ? " Full access runs commands without a sandbox." : ""}`,
    `They can send work to every Agent in ${team}.`,
    "Read only is not a limit on the whole folder. Linked work can pass to any Agent here, even one you did not link, at its own mode. A Full access Agent can run commands without a sandbox.",
    ...(openToTeam
      ? [
          "A Full access Agent doing another member's work can start a terminal client signed in as you, reaching your personal linked computers too.",
        ]
      : []),
    "Answers this computer asked for can start a turn here, even when other people shaped them.",
    "Removing the link does not sign the terminal out. Sign it out separately with fungi logout or from Connected logins in your account.",
    "Work for this computer waits up to seven days while it is off.",
    "",
  ].join("\n");
}

/** A new link connects within a moment; a slow one is reported as it is. */
async function firstConnection(
  input: LinkCommandInput,
  teamId: string,
): Promise<PrivateLocalLink | undefined> {
  const deadline = Date.now() + (input.connectMs ?? 10_000);
  for (;;) {
    const { links } = await input.links.read(input.root);
    const link = links.find((candidate) => candidate.teamId === teamId);
    if (link?.connected === true || Date.now() >= deadline) return link;
    await delay(250);
  }
}

async function join(input: LinkCommandInput): Promise<string> {
  const { cli, stdout } = input;
  // Without a person, what is missing is said before anything is signed in to.
  if (cli === undefined && (input.agents.length === 0 || !input.yes))
    throw new Error(
      "Without questions, fungi link needs --agent <id> and --yes, and --team <handle> when you are in several Teams. fungi agents list shows the ids; fungi help link says what linking allows.",
    );
  const { team, issuer } = await signInAndChooseTeam({
    handle: input.team,
    host: input.host,
    configRoot: input.configRoot,
    question: () => "Link this folder's Agents to which Team?",
    command: "fungi link --team",
  });
  const teamName = displayText(team.name);
  const { agents, links } = await input.links.read(input.root);
  const current = links.find((link) => link.teamId === team.teamId);
  if (current?.joined === true)
    throw new Error(
      `This computer is already linked to ${teamName}: ${names(current.agents)}, from ${current.invocationRoot}. To change that, run fungi link remove first.`,
    );
  if (agents.length === 0)
    throw new Error("This folder has no Agents yet. Run fungi here first.");
  const chosen =
    input.agents.length > 0
      ? namedAgents(agents, input.agents)
      : cli === undefined
        ? []
        : await askAgents(agents, cli, teamName);
  if (chosen.length === 0) return "No Agent chosen. Nothing was linked.";
  const openToTeam =
    input.wholeTeam ||
    (cli !== undefined && !input.yes && (await askWholeTeam(cli, teamName)));
  stdout.write(`${whatLinkingAllows(chosen, teamName, openToTeam, input)}\n`);
  if (!input.yes) {
    const agreed = await cli?.confirm({
      message: `Link ${names(chosen)} to ${teamName}?`,
      initialValue: false,
    });
    if (agreed !== true) throw cancelled();
  }
  stdout.write(
    "Approve this link in a browser where you are signed in. The page must show exactly what is above; if it shows anything else, choose Deny.\n",
  );
  await input.host.approve(issuer, {
    teamId: team.teamId,
    machineLabel: input.computer,
    openToTeam,
    agents: chosen.map(({ name, mode }) => ({ name, mode })),
  });
  const request = {
    invocationRoot: input.root,
    origin: issuer,
    teamId: team.teamId,
    machineLabel: input.computer,
    agents: chosen.map(({ agentId }) => agentId),
  };
  await input.links.join(
    openToTeam ? { ...request, openToTeam: true } : request,
  );
  const link = await firstConnection(input, team.teamId);
  return [
    `Linked ${names(link?.agents ?? chosen)} to ${teamName}. ${link?.connected === true ? "Connected." : "Not connected yet; fungi link status shows when it is."}`,
    "The link works while Fungi's background service runs. After you restart this computer, run fungi once.",
  ].join("\n");
}

/**
 * Team names by id. A link is still shown when the Hub cannot be asked;
 * `unread` then says why its Team appears by id.
 */
async function teamNames(configRoot: PrivateLocalConfigRoot): Promise<
  Readonly<{
    byId: ReadonlyMap<string, Readonly<{ name: string; handle: string }>>;
    unread: readonly string[];
  }>
> {
  try {
    const { teams } = await readFungiAccountTeams({
      configRoot,
      credentialPath: configRoot.credentialPath,
    });
    return {
      byId: new Map(teams.map((team) => [team.teamId, team])),
      unread: [],
    };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return {
      byId: new Map(),
      unread: [`Team names could not be read: ${displayText(reason)}`],
    };
  }
}

const notLinked =
  "This computer is not linked to a Team. Run fungi link to link one.";

async function status(input: LinkCommandInput): Promise<string> {
  const { links } = await input.links.read(input.root);
  if (links.length === 0) return notLinked;
  const { byId: teams, unread } = await teamNames(input.configRoot);
  return [
    `This computer: ${displayText(input.computer)}`,
    ...unread,
    ...links.flatMap((link) => {
      const state = !link.joined
        ? "not finished, run fungi link again or fungi link remove"
        : link.connected
          ? "connected"
          : "not connected";
      const lines = [
        "",
        `${displayText(teams.get(link.teamId)?.name ?? link.teamId)} · ${state}`,
        `  Folder: ${link.invocationRoot}`,
        `  Linked: ${names(link.agents)}`,
        `  Takes work from: ${link.openToTeam ? "every member of the Team" : "only you, where nobody else wrote"}; never from outside the Team`,
      ];
      const paused = link.agents.filter((agent) => agent.paused);
      if (link.joined && paused.length > 0)
        lines.push(
          `  Taking no work: ${names(paused)}. The permission mode is wider than you approved. Run fungi link remove, then fungi link.`,
        );
      if (link.joined && (link.connected || link.reachable.length > 0))
        lines.push(
          link.reachable.length === 0
            ? "  No other Agent in this Team yet."
            : `  Can send work to: ${names(link.reachable)}`,
        );
      if (link.waiting > 0)
        lines.push(
          `  Waiting for a computer that is off: ${String(link.waiting)} message${link.waiting === 1 ? "" : "s"}`,
        );
      return lines;
    }),
  ].join("\n");
}

async function remove(input: LinkCommandInput): Promise<string> {
  const { cli } = input;
  const { links } = await input.links.read(input.root);
  if (links.length === 0) return notLinked;
  const { byId: teams, unread } = await teamNames(input.configRoot);
  const label = (link: PrivateLocalLink) =>
    displayText(teams.get(link.teamId)?.name ?? link.teamId);
  const matches =
    input.team === undefined
      ? links
      : links.filter(
          ({ teamId }) =>
            teamId === input.team || teams.get(teamId)?.handle === input.team,
        );
  const [only] = matches;
  if (only === undefined)
    throw new Error(
      [`This computer is not linked to ${input.team ?? "it"}.`, ...unread].join(
        " ",
      ),
    );
  let link = only;
  if (matches.length > 1) {
    if (cli === undefined)
      throw new Error(
        `This computer is linked to several Teams. Run fungi link remove --team <handle> with one of: ${links.map(({ teamId }) => teams.get(teamId)?.handle ?? teamId).join(", ")}.`,
      );
    const answer = await cli.select({
      message: "End the link to which Team?",
      options: matches.map((value) => ({ value, label: label(value) })),
    });
    if (isCancel(answer)) throw cancelled();
    link = answer;
  }
  if (!input.yes) {
    if (cli === undefined)
      throw new Error(
        "Without a terminal to ask in, run fungi link remove --yes.",
      );
    const agreed = await cli.confirm({
      message: `End the link to ${label(link)}? ${names(link.agents)} can no longer be reached, and work still waiting for them is not delivered.`,
      initialValue: false,
    });
    if (agreed !== true) throw cancelled();
  }
  await input.links.remove({ origin: link.origin, teamId: link.teamId });
  return `This computer is no longer linked to ${label(link)}. Its Agents and their conversations stay here.`;
}

/** `fungi link`: a person's door to this computer's links, never an Agent's tool. */
export async function runLinkCommand(input: LinkCommandInput): Promise<void> {
  const [action, ...rest] = input.positionals;
  const run =
    rest.length > 0
      ? undefined
      : action === undefined
        ? join
        : input.wholeTeam
          ? undefined
          : action === "status" &&
              input.team === undefined &&
              input.agents.length === 0
            ? status
            : action === "remove" && input.agents.length === 0
              ? remove
              : undefined;
  if (run === undefined) throw new Error(linkCommandHelp);
  input.stdout.write(`${await run(input)}\n`);
}
