import type { BoardRows } from "./model.js";
import { displayText } from "../shell/display-text.js";

/** A single read of the board for pipes; uses the same rows as --json. */
export function renderBoardText(rows: BoardRows): string {
  if (rows.failure !== undefined) throw new Error(rows.failure);
  const lines = ["Needs you"];
  if (rows.needs.length === 0) lines.push("Nothing needs you.");
  for (const item of rows.needs)
    lines.push(`${displayText(item.agentName)}: ${displayText(item.summary)}`);
  lines.push("", "Agents");
  if (rows.lanes.length === 0) lines.push("No Agents in this folder.");
  for (const lane of rows.lanes)
    lines.push(
      `${displayText(lane.name)}: ${lane.state}${lane.detail === undefined ? "" : ` · ${displayText(lane.detail)}`}`,
    );
  return `${lines.join("\n")}\n`;
}
