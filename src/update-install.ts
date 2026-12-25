import {
  readlink,
  realpath,
  rename,
  symlink,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import process from "node:process";
import { asCliFailure } from "./cli-failure.js";

async function command(launcher: string, args: readonly string[], log: string) {
  const child = Bun.spawn([launcher, ...args], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  await writeFile(log, stderr, { flag: "a", mode: 0o600 });
  if (code !== 0)
    throw new Error("Fungi could not stop or reopen its Local service");
}

/** Replace only the user's launcher link, on the same filesystem. */
async function replaceLink(link: string, target: string) {
  const directory = await mkdtemp(`${link}.update-`);
  const temporary = join(directory, "launcher");
  try {
    await symlink(target, temporary);
    await rename(temporary, link);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Names every failure in order, then what to do. The first one is the cause. */
function activationError(failures: readonly Error[], advice: string) {
  const [cause] = failures;
  const reasons = failures.map(
    ({ message }) => `${message.replace(/\.$/u, "")}.`,
  );
  return new AggregateError(
    failures,
    `Update activation failed: ${reasons.join(" ")} ${advice}`,
    { cause },
  );
}

/** The build and copied-store proof must finish before this activation begins. */
export async function installFungiCandidate(
  link: string,
  candidate: string,
  project: string,
): Promise<void> {
  const oldTarget = await readlink(link);
  const oldLauncher = resolve(dirname(link), oldTarget);
  const log = resolve(dirname(candidate), "activation.log");
  await command(oldLauncher, ["stop"], log).catch((cause: unknown) => {
    const { message } = asCliFailure(cause, "The update could not start");
    throw new Error(`${message}. Inspect ${log}.`, { cause });
  });
  let swapped = false;
  try {
    await replaceLink(link, candidate);
    swapped = true;
    await command(
      candidate,
      ["sessions", "status", "--last", "--json", "-C", project],
      log,
    );
  } catch (activationFailure: unknown) {
    const failures = [
      asCliFailure(activationFailure, "The new version did not start"),
    ];
    // Stop only the failed candidate service before restoring the old launcher.
    if (swapped) {
      const stopFailure = await command(candidate, ["stop"], log).catch(
        (cause: unknown) =>
          new Error("The candidate service could not be stopped", { cause }),
      );
      if (stopFailure !== undefined) failures.push(stopFailure);
      try {
        await replaceLink(link, oldTarget);
      } catch (cause: unknown) {
        const restore = asCliFailure(cause, "Unknown failure");
        failures.push(
          new Error(
            `The previous launcher could not be put back: ${restore.message}`,
            { cause },
          ),
        );
        throw activationError(
          failures,
          `Point ${link} at ${oldTarget}, then run fungi resume --last. Inspect ${log}; keep the Saved Session files.`,
        );
      }
    }
    try {
      await command(
        oldLauncher,
        ["sessions", "status", "--last", "--json", "-C", project],
        log,
      );
    } catch (cause: unknown) {
      failures.push(
        new Error(
          "The previous launcher was restored, but its service could not reopen",
          { cause },
        ),
      );
      throw activationError(
        failures,
        `Inspect ${log}; run fungi resume --last; keep the Saved Session files.`,
      );
    }
    throw activationError(
      failures,
      `Restored the previous launcher and Local service. Inspect ${log}; run fungi resume --last.`,
    );
  }
}

/** Find the actual PATH entry, rather than assuming npm's global prefix. */
export async function installedFungiLink(): Promise<string> {
  const child = Bun.spawn(["which", "fungi"], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0 || text.trim() === "")
    throw new Error("Fungi launcher is not on PATH");
  const link = text.trim();
  await readlink(link);
  if (process.env.FUNGI_LAUNCHER === undefined)
    throw new Error("Run fungi update through the installed bundled launcher");
  if ((await realpath(link)) !== (await realpath(process.env.FUNGI_LAUNCHER)))
    throw new Error(
      "The launcher on PATH changed; run fungi update through that installed launcher",
    );
  return link;
}
