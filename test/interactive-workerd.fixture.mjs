// Resolve through the installed product, with npm lifecycle scripts disabled.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import process from "node:process";
import console from "node:console";

const installed = createRequire(process.argv[2]);
const { Miniflare, convertV4MiniflareOptions } = installed("miniflare");
const workerd = createRequire(installed.resolve("miniflare"))(
  "workerd",
).default;
execFileSync(workerd, ["--version"], { stdio: "inherit" });
const worker = new Miniflare(
  convertV4MiniflareOptions({
    modules: [
      {
        type: "ESModule",
        path: "ftux-runtime.mjs",
        contents:
          'export default { fetch() { return new Response("FTUX_WORKERD_READY"); } }',
      },
    ],
    compatibilityDate: "2026-09-02",
    cf: false,
  }),
);
try {
  const response = await worker.dispatchFetch("http://fixture.invalid/");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "FTUX_WORKERD_READY");
  console.log("PASS installed workerd serves a Worker without postinstall");
} finally {
  await worker.dispose();
}
