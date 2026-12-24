import type { Subprocess } from "bun";
import { clearTimeout, setTimeout } from "node:timers";

/**
 * Only a hung child reaches this: no test here proves how fast a child is.
 * Give such a test a longer limit than this one, so the child's own message
 * is the one reported.
 */
export const childHangLimit = 60_000;

/** Collect a child's result, or say plainly that it hung and what it had printed. */
export async function finishedChild(
  child: Subprocess<"ignore" | "pipe" | "inherit", "pipe", "pipe">,
  limit = childHangLimit,
) {
  const hang = new AbortController();
  const timer = setTimeout(() => {
    hang.abort();
    child.kill("SIGKILL");
  }, limit);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (hang.signal.aborted)
      throw new Error(
        `Child timed out after ${String(limit)} ms.\nstdout: ${stdout}\nstderr: ${stderr}`,
      );
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}
