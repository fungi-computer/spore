import type { LocalProgram } from "./panes/terminal/index.js";

/** Reuse the installed CLI's diagnostics and project browser in owned terminal panes. */
export function builtinPrograms(
  host: Readonly<{
    command: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string>>;
  }>,
): readonly LocalProgram[] {
  return [
    {
      alias: "doctor",
      name: "Doctor",
      description: "Check this installation and model sign-ins",
    },
    {
      alias: "status",
      name: "Status",
      description: "Show model and Fungi account sign-in status",
    },
    {
      alias: "board",
      name: "Board",
      description: "Browse this project's work",
    },
  ].map(({ alias, name, description }) => ({
    kind: `builtin-${alias}`,
    name,
    description,
    aliases: [alias],
    command: [...host.command, alias],
    cwd: host.cwd,
    env: { ...host.env, FUNGI_TUI_PANE: "1" },
    focus: false,
  }));
}
