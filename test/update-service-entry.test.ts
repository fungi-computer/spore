import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { finishedChild } from "./child-hang-limit.js";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.js";

for (const refuse of [false, true]) {
  test(`the actual internal restart entry creates one fresh public ensure owner (${refuse ? "refusal" : "success"})`, async () => {
    const isolated = await createIsolatedCliEnvironment();
    const home = isolated.home;
    const trace = join(home, "manager.log");
    try {
      const child = Bun.spawn(
        [
          process.execPath,
          "--preload",
          join(import.meta.dir, "fixtures/update-service-manager.ts"),
          join(import.meta.dir, "../dist/cli.js"),
          "--internal-service-restart",
        ],
        {
          cwd: home,
          env: {
            ...isolated.env,
            FUNGI_TEST_UPDATE_TRACE: trace,
            FUNGI_TEST_UPDATE_REFUSE: refuse ? "1" : "0",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(await finishedChild(child)).toEqual({
        exitCode: refuse ? 1 : 0,
        stdout: "",
        stderr: refuse ? "fungi: Fixture version ensure refused\n" : "",
      });
      expect(await readFile(trace, "utf8")).toBe(
        "new manager\npublic ensure\n",
      );
    } finally {
      await isolated.cleanup();
    }
  }, 90_000);
}
