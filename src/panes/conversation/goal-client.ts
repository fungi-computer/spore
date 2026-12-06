import type { ClientEntryV1 } from "../../button/index.js";

/**
 * A terminal has no Resume button, so a paused goal's row keeps its command as
 * the hint: the web says "Goal paused", the terminal "Goal paused (/goal
 * resume)". Every other client is the extension's own.
 */
export function withTerminalGoalHint(entry: ClientEntryV1): ClientEntryV1 {
  const contribute = entry.contribute;
  if (entry.id !== "botanical-session-goal" || contribute === undefined)
    return entry;
  return {
    ...entry,
    contribute: (view) => {
      const contribution = contribute(view);
      return {
        ...contribution,
        panel: contribution.panel.map((row) => {
          if (
            row.id !== "goal" ||
            !row.title.startsWith("Goal paused") ||
            row.title.includes("/goal resume")
          )
            return row;
          const [status = "", ...rest] = row.title.split(" · ");
          return {
            ...row,
            title: [`${status} (/goal resume)`, ...rest].join(" · "),
          };
        }),
      };
    },
  };
}
