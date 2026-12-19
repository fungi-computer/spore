import { z } from "zod";

/** Job control creates several process groups in one verified PTY session. */
export function sessionTerminator() {
  const program = Bun.which("pkill", { PATH: "/usr/bin:/bin" });
  if (program === null) return null;
  return (id: number) =>
    Bun.spawn([program, "-KILL", "-s", String(z.int32().gt(1).parse(id))], {
      stdout: "ignore",
      stderr: "pipe",
    }).exited;
}
