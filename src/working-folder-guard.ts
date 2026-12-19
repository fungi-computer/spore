import { writeSync } from "node:fs";
import process from "node:process";
import { lostWorkingFolderMessage } from "./working-folder.js";

// cli.tsx imports this first. Modules that read process.cwd() while loading
// (miniflare, through graceful-fs) run after it, so a deleted folder ends here
// with one sentence instead of their stack trace.
const lost = lostWorkingFolderMessage();
if (lost !== undefined) {
  writeSync(2, `fungi: ${lost}\n`);
  process.exit(1);
}
