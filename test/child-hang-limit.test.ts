import { expect, test } from "bun:test";
import { finishedChild } from "./child-hang-limit.js";

test("a hung child fails as timed out and shows what it had printed", async () => {
  const child = Bun.spawn(
    ["/bin/sh", "-c", "echo started >&2; exec sleep 300"],
    { stdout: "pipe", stderr: "pipe" },
  );
  // The output is awaited by the helper, so any limit proves the same message.
  const failure = await finishedChild(child, 1_000).catch(
    (cause: unknown) => cause,
  );
  expect(failure).toBeInstanceOf(Error);
  expect(String(failure)).toContain("Child timed out after 1000 ms");
  expect(String(failure)).toContain("started");
  expect(child.signalCode).toBe("SIGKILL");
});

test("a child that ends by itself reports its own exit code and output", async () => {
  const child = Bun.spawn(["/bin/sh", "-c", "echo out; echo err >&2; exit 3"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await finishedChild(child)).toEqual({
    exitCode: 3,
    stdout: "out\n",
    stderr: "err\n",
  });
});
