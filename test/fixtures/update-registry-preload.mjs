import { spyOn } from "bun:test";
import { captureSignalForSpy } from "../../../../tooling/proof-runner/process-group.mjs";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";

const trace = process.env.FUNGI_UPDATE_PROOF_TRACE;
if (trace === undefined) throw new Error("Missing isolated update proof trace");
if (process.argv[1] !== process.env.FUNGI_UPDATE_PROOF_CLI)
  throw new Error("Refusing a launcher outside the disposable installation");
appendFileSync(
  trace,
  `${JSON.stringify({
    at: new Date().toISOString(),
    pid: process.pid,
    args: process.argv.slice(1),
    build: process.env.FUNGI_BUNDLED_BUILD_ID,
  })}\n`,
);
const fetch = globalThis.fetch;
// The registry is the only injected network boundary. Local's real HTTP
// transport, service process, SQLite, launcher and TUI are not replaced.
globalThis.fetch = (input, options) => {
  const url = new URL(
    input instanceof globalThis.Request ? input.url : String(input),
  );
  if (url.hostname === "registry.npmjs.org")
    return Promise.resolve(globalThis.Response.json({ version: "0.1.1" }));
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost")
    return Promise.reject(new Error(`Unexpected proof network: ${url.origin}`));
  return fetch(input, options);
};

// Observe the real terminal teardown without replacing its behavior. Session
// cleanup may retire the old service before the next launcher starts.
if (process.argv[2] === "sessions" && process.argv[3] === "resume") {
  const { CliRenderer } = await import("@opentui/core");
  const destroy = CliRenderer.prototype.destroy;
  CliRenderer.prototype.destroy = function (...args) {
    try {
      return destroy.apply(this, args);
    } finally {
      appendFileSync(
        trace,
        `${JSON.stringify({ event: "terminalClosed", at: new Date().toISOString(), pid: process.pid, args: [] })}\n`,
      );
    }
  };
}

const forward = captureSignalForSpy();
spyOn(process, "kill").mockImplementation((pid, signal) => {
  appendFileSync(
    trace,
    `${JSON.stringify({ event: "signal", at: new Date().toISOString(), pid: process.pid, target: pid, signal, args: [] })}\n`,
  );
  return forward(pid, signal);
});
process.on("exit", (code) => {
  appendFileSync(
    trace,
    `${JSON.stringify({ event: "exit", at: new Date().toISOString(), pid: process.pid, code, args: [] })}\n`,
  );
});
