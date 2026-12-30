import { fungiAccountCommandHelp } from "@fungi.computer/truffle";
import { agentsCommandHelp } from "./agents-command.js";
import { schedulesCommandHelp } from "./schedules-command.js";
import { computerCommandHelp } from "./computer-command.js";
import { computersCommandHelp } from "./computers-command.js";
import { appCommandHelp, oysterCommandHelp } from "./door-command.js";
import { extensionCommandHelp } from "./extension-command.js";
import { linkCommandHelp } from "./link-command.js";
import { vmCommandHelp } from "./vm-command.js";

/** Public help for the fungi command; internal commands answer only by name. */
const help = `Usage: fungi [command] [options]

Start here:
  fungi                          Open your conversations in this folder
  fungi new                      Start a new conversation

First time? Run fungi in your project folder, choose a subscription, finish
browser sign-in, then send a prompt. A provider API key or funded Fungi Team
also works. Check unfinished setup with fungi doctor.

Conversations:
  fungi resume [<id>] [--last]   Reopen a saved conversation
  fungi sessions <action>        List, resume or inspect saved conversations
  fungi agents <action>          List, archive or restore this folder's Agents
  fungi schedules <action>       List, pause or delete this folder's schedules
  fungi run [prompt]             Run one prompt and print the answer
  fungi acp                      Connect an editor (Zed, Neovim) via ACP

Account:
  fungi login                    Sign in to Fungi or another model provider
  fungi logout                   Sign out of a model provider
  fungi status                   Show what you're signed in to
  fungi account [teams|use-team <id>|balance]
                                 Read your Fungi account and choose its Team
  fungi doctor                   Check platform, sign-in and model readiness

Linked computers:
  fungi link [status|remove]     Let your Team's Agents send work to Agents here

Team Computers:
  fungi team [handle]            Connect this folder to a Team
  fungi computers [start <name>]
                                 List or start your Team's Computers
  fungi computer <action>        Create, start, attach or ssh Computers
  fungi mcp show|use|forget      Manage this project's Team MCP address

Oyster and Apps:
  fungi oyster try [dir]         Run your own Apps on this machine
  fungi oyster <command>         Also install-apps and install
  fungi app create [dir]         Create a Fungi App
  fungi app <command>            Also dev, build and install

Run in a VM:
  fungi vm [login|stop|rm]       Open fungi in a Lima Linux VM with only this
                                 folder mounted

Fungi itself:
  fungi extension <action>       Add, list, remove, enable or disable extensions
  fungi permissions <action>     List or remove Always-allow command rules
  fungi board                    What needs you, what is stuck, what shipped
  fungi stop                     Stop the local background service
  fungi reload                   Reload configuration for the next turn
  fungi update                   Update fungi to the latest release
  fungi help [command]           Show help for one command

Options:
  -h, --help                     Show help for fungi or a command
  -V, --version                  Print the fungi CLI version
  -C, --cd <path>                Project folder (default: current folder)
      --extension <entry>        Enable an installed client extension
                                 (repeatable)
      --yes                      Save local-only setup, no prompts, then exit
      --yolo, --full-access      Run this Agent's commands without a sandbox
      --workspace                Run commands in the project sandbox
                                 (Git writes ask first)
      --read-only                Run commands in the read-only sandbox

Choose models and thinking levels inside fungi with /model and /thinking.
Saved conversations remain after fungi stop.
`;

const sessionOptions = `  -C, --cd <path>                Project directory (default: current folder)
      --yolo, --full-access      Run without a sandbox
      --workspace                Require the project sandbox
      --read-only                Require the read-only sandbox
      --fungi-mcp <url>          Select and remember a hosted Team Computer
      --extension <entry>
                                 Enable an installed client extension
                                 (repeatable)`;

const commandHelp = new Map<string, string>(
  Object.entries({
    acp: `Usage: fungi acp [-C dir]
       fungi acp login [login options]

Serve stable ACP over stdin/stdout for editors such as Zed. Sessions and work
belong to the shared Local service and survive editor disconnects. Sign in with
fungi login before prompting. Model selection belongs to the Local Agent.

  -C, --cd <path>                Project directory (default: current folder)

Editors launch fungi with args ["acp"]. Terminal authentication appends "login"
and uses the ordinary Fungi login flow.
`,
    doctor:
      "Usage: fungi doctor [-C dir]\n\nReport platform, glibc, saved sign-in, model availability, HTTP connectivity\nand installed version.\n",
    new: `Usage: fungi new [options]

Start a new conversation in this folder, skipping the conversation list.

  -C, --cd <path>                Project directory (default: current folder)
      --yolo, --full-access      Run without a sandbox
      --workspace                Require the project sandbox
      --read-only                Require the read-only sandbox
      --extension <entry>        Enable an installed client extension
                                 (repeatable)
`,
    resume: `Usage: fungi resume [<number|session-id|prefix>] [--last] [options]

Pick a saved Session in this project, reopen one by its listed number,
Session ID or a unique ID prefix (resolved exactly as fungi sessions
resume), or reopen the latest with --last.

      --last                     Resume the most recent local Session
${sessionOptions}
`,
    sessions: `Usage: fungi sessions list [-C dir]
       fungi sessions resume <number|session-id|prefix> [options]
       fungi sessions resume --last [options]
       fungi sessions show <id>|--last [-C dir] [--errors] [--json]
       fungi sessions status [id|--last] [-C dir] [--json]
       fungi sessions watch <id>|--last [-C dir] [--errors] [--json]

List the same recent-first Sessions as the TUI picker. Resume by the number,
full Session ID, or a unique ID prefix shown in the list; --last chooses the
latest. Resume takes the options in fungi help resume. Show and watch inspect
at most 100 messages through the authenticated Local service. Status prints a
stable schemaVersion 2 state for automation; without an ID it selects the
latest Session in this project.
`,
    run: `Usage: fungi run [prompt] [options]

Run one prompt in a local Session and print the answer. Reads the prompt from
stdin when it is omitted. If the conversation is busy or waiting on you, the
prompt is queued there and run exits without an answer. Ctrl-C stops only this
prompt.

--yolo, --workspace and --read-only change the Agent's mode for every window on
it, and the mode stays after the run ends.

  -C, --cd <path>                Project directory (default: current folder)
      --yolo, --full-access      Run without a sandbox
      --workspace                Require the project sandbox
      --read-only                Require the read-only sandbox
      --agent <id>               Agent to run in when the folder has several
      --session <id>             Conversation to run in (ID or unique prefix
                                 from fungi sessions list); default: newest
      --fungi-mcp <url>          Give the Agent tools on a Team Computer
`,
    login: `Usage: fungi login
       fungi login --device [--hub <origin>]
       fungi login --provider <id> [--auth-type oauth|api_key] [--method <id>]

In a terminal, fungi login asks how fungi should reach a model: a
subscription sign-in (recommended), your Fungi account, or an API key. An
installed extension can add a subscription sign-in; see fungi extension.
Without a terminal it starts the Fungi browser sign-in.

Signing in to Fungi opens your browser once and asks which Team pays for
models. The same account serves Team tools.

No browser on this computer (SSH, a server): run fungi login --device, open
the printed page on any device where you're signed in to Fungi, check the
code and approve. Device login is for existing accounts.

A subscription over SSH: run fungi login --provider <id> --auth-type oauth and
open the printed link on any machine. When the sign-in offers a copy-code
method, fungi picks it over SSH; paste the authorization code or the final
redirect URL back into fungi.

      --provider <id>            Model provider, e.g. fungi, anthropic, openai
      --auth-type <type>         oauth (subscription) or api_key
      --method <id>              Provider login choice (browser or device-code)
      --device                   Sign in to Fungi by approving a code elsewhere
      --hub <origin>             Fungi Hub (default: fungi.computer)
      --fungi-mcp <url>          Advanced: sign in to one Team MCP endpoint
`,
    status: `Usage: fungi status [--provider <id>]

Show your Fungi account and Team, then the model providers you're signed in to.

      --provider <id>            Show one model provider only
`,
    logout: `Usage: fungi logout [--provider <id>]
       fungi logout --fungi-mcp <url>

Log out of a model provider, or remove the saved Fungi MCP login for the
origin of <url> and ask that Fungi Hub to revoke it.

      --provider <id>            Model provider to log out of
      --fungi-mcp <url>          Team MCP endpoint or Fungi origin
`,
    serve: `Usage: fungi serve --workers <file> --listen <url>

Run a foreground worker server for programmatic clients.

      --workers <file>           Worker definitions
      --listen <url>             Listen address
`,
    update: `Usage: fungi update [--allow-downgrade]

Update fungi to the latest release of @fungi.computer/spore on npm. Newer
installed builds stay installed unless --allow-downgrade explicitly requests
the older latest release. npm checks package integrity; fungi verifies the
new launcher before restarting its service and restores the previous version
if the new one does not start. Saved conversations stay.
Installed with install.sh? Run the install command again instead.
`,
    "git-credential": `Usage: fungi git-credential remote|get|store|erase\n       --hub <origin> --team <id>

Git credential helper for a Fungi Team's tracker. Git runs it for you; it is
not meant to be run by hand.
`,
    board: `Usage: fungi board [-C <directory>] [--json]

Show what needs you across this folder's Agents, which Agents are stuck, and
what shipped today. It reads each Agent's saved state without starting the
Agent. Without a terminal, prints a plain snapshot.
--json prints what needs attention once, as schemaVersion 1, for scripts
and Agents. It needs no terminal. It includes parents, ages and escalation
provenance, without the display cut. It reads no shipping source. A failed read
is written as readFailure before exiting non-zero.
What shipped comes from board.shipping in .fungi/settings.json (in the
folder or your home), as git or npm sources:
  {"board":{"shipping":[{"kind":"git","ref":"main","shows":"landed"},
                        {"kind":"npm","packages":["@scope/package"]}]}}
With none named, a Git folder shows its current branch. Run it from Open pane
(see fungi extension) and Enter opens the conversation beside it.
`,
    reload: `Usage: fungi reload [-C <directory>]

Validate Team MCP connections, extension rosters and the invoking shell's PATH.
Configuration reloaded; applies from the next turn. In-flight turns keep their
captured configuration. Invalid input keeps the entire old configuration.
Changed versions/configuration of an existing extension need a restart:
run fungi stop, then reopen fungi.`,
    stop: `Usage: fungi stop

Stop the shared local background service. Saved Sessions remain.
`,
    team: `Usage: fungi team [handle] [-C <path>]

Connect this folder to one of your Teams. Signs in first if needed, asks which
Team when you are in several, saves it for the folder and makes one Team call.
A running conversation uses it from the next turn. Inside fungi, use /team.
The first sign-in makes that Team pay for Fungi models; later runs never change
the payer (fungi account use-team does).
`,
    mcp: `Usage: fungi mcp show [-C <path>]
       fungi mcp use <url> [--from-file -] [-C <path>]
       fungi mcp forget [-C <path>]

Show, switch, or forget this project's MCP endpoint. For an Oyster, use
--from-file - to read its oyk_ key from stdin, never a command-line argument.
The project stores only the address and authentication selection. Local owns
credentials; fungi login remains the Hub sign-in path. A running Local service
uses a change from the next turn. To connect a Hub Team, use fungi team.
`,
    computer: computerCommandHelp,
    vm: vmCommandHelp,
    extension: extensionCommandHelp,
    permissions: `Usage: fungi permissions list [-C <project>]
       fungi permissions remove '["git","push"]' [-C <project>]

List or remove direct-argv Always-allow prefixes. All rules belong to the project and apply to every Agent in it. Removing a rule restores the card.
Only a human answer on an approval card can create a rule.
`,
    oyster: oysterCommandHelp,
    app: appCommandHelp,
    computers: computersCommandHelp,
    agents: agentsCommandHelp,
    schedules: schedulesCommandHelp,
    link: linkCommandHelp,
    account: fungiAccountCommandHelp,
  }),
);

export function helpFor(command: string | undefined): string {
  if (command === undefined || command === "help") return help;
  const text = commandHelp.get(command);
  if (text === undefined) throw new Error(`Unknown fungi command: ${command}`);
  return text;
}
