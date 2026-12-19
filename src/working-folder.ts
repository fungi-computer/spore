import { statSync } from "node:fs";
import process from "node:process";
import { resolve } from "node:path";

/**
 * The one sentence for a folder that is gone. Every entry that needs a folder
 * (the shell's own, `--cd`) names it here, so the cause reads the same.
 */
export function folderGoneMessage(folder: string): string {
  return `This folder no longer exists: ${folder}. Open a terminal in an existing folder and run fungi again.`;
}

/** The message when the shell's own folder was deleted, or undefined when it exists. */
export function lostWorkingFolderMessage(
  readFolder: () => string = () => process.cwd(),
  shellFolder: string | undefined = process.env.PWD,
): string | undefined {
  try {
    readFolder();
    return undefined;
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT"))
      throw cause;
    return folderGoneMessage(shellFolder ?? "the folder fungi was started in");
  }
}

/** Refuse a project folder (`--cd`) that does not exist, naming it. */
export function requireProjectFolder(folder: string): void {
  let directory = false;
  try {
    directory =
      statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch (cause) {
    if (!(
      cause instanceof Error &&
      "code" in cause &&
      cause.code === "ENOTDIR"
    ))
      throw cause;
  }
  if (!directory) throw new Error(folderGoneMessage(folder));
}

/** Resolve and validate the CLI's explicit folder before dispatching any command. */
export function resolveWorkingFolder(base: string, folder?: string): string {
  const resolved = resolve(base, folder ?? ".");
  if (folder !== undefined) requireProjectFolder(resolved);
  return resolved;
}
