import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir, loadavg } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { spawn } from "bun";
import { mock } from "bun:test";
import { bindSessionExtension } from "@fungi.computer/session-wire";
import { mcpFormApprovalContract } from "@fungi.computer/truffle";
import { createPrivateLocalServiceManager } from "@fungi.computer/truffle/service";
import { createIsolatedCliEnvironment } from "./cli-test-isolation.ts";

const { values } = parseArgs({
  options: { "startup-refusal": { type: "boolean", default: false } },
});

const { capturePrivateLocalExecPath } = await import(
  new URL(
    "./private-local-exec-path.js",
    import.meta.resolve("@fungi.computer/truffle"),
  ).href
);
const clientPath = capturePrivateLocalExecPath(
  process.env.PATH ?? "/usr/bin:/bin",
  process.cwd(),
);

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const isolated = await createIsolatedCliEnvironment();
const root = await mkdtemp(join(tmpdir(), "fungi-installed-cli-"));
const serviceDirectory = join(isolated.home, ".fungi", "service");
const measurements = [];
async function invoke(args, extraEnv = {}) {
  process.stderr.write(`Installed CLI proof: ${JSON.stringify(args)}\n`);
  const started = globalThis.performance.now();
  const child = spawn([process.execPath, cli, ...args], {
    cwd: root,
    env: isolated.environment({
      PATH: clientPath,
      ...extraEnv,
    }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const deadline = setTimeout(() => child.kill(), 30_000);
  try {
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new globalThis.Response(child.stdout).text(),
      new globalThis.Response(child.stderr).text(),
    ]);
    measurements.push({
      args,
      exit,
      milliseconds: globalThis.performance.now() - started,
    });
    return { exit, stdout, stderr };
  } finally {
    clearTimeout(deadline);
  }
}

const loadBefore = loadavg();
const heldRun = Promise.withResolvers();
const releaseRun = Promise.withResolvers();
let modelCalls = 0;
let hookCode;
let hookModelCalls = 0;
let escalationCode;
let escalationModelCalls = 0;
let homeModelCalls = 0;
let report;
await mkdir(serviceDirectory, { recursive: true });
let serviceRun;
let serviceSettled = false;
let stopService;
let owner;
let reopened;
let failure;
const manager = createPrivateLocalServiceManager({
  directory: serviceDirectory,
  executionPath: clientPath,
});
try {
  // The refusal case owns startup and cleanup, within its existing 10s bound.
  // Grammar smoke belongs to the complete proof, not to that failure path.
  if (!values["startup-refusal"]) {
    for (const args of [["--help"], ["-h"]]) {
      const result = await invoke(args);
      assert.equal(result.exit, 0, result.stderr);
      assert.match(result.stdout, /Usage: fungi/u);
    }
    for (const args of [
      ["not-a-command"],
      ["--not-an-option"],
      ["run", "one", "two"],
    ]) {
      const result = await invoke(args);
      assert.equal(result.exit, 1, result.stderr);
      assert.match(
        result.stderr,
        /Unknown fungi command|Unknown option|at most one prompt/u,
      );
    }
  }

  // Retain the native package proof's deterministic provider boundary. The owner,
  // SQLite, admission, observation and child CLI are the installed implementation.
  const model = {
    id: "gpt-6-luna",
    name: "Installed CLI proof",
    api: "private-local-proof",
    provider: "openai",
    baseUrl: "http://127.0.0.1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
    maxTokens: 1_024,
  };
  const answer = "INSTALLED_CLI_OK";
  function fixtureReply(context) {
    if (JSON.stringify(context).includes("Prove Home direct files")) {
      homeModelCalls += 1;
      const system = context.messages.find(({ role }) => role === "system");
      for (const name of ["read", "list", "glob", "grep", "apply_patch"])
        assert.ok(system?.toolsAdded?.some((tool) => tool.name === name));
      const previous = context.messages.at(-1);
      if (homeModelCalls > 1) {
        assert.equal(previous?.role, "toolResult");
        assert.equal(previous.isError, false);
      }
      if (homeModelCalls === 2)
        assert.match(JSON.stringify(previous.content), /before/u);
      return homeModelCalls < 3
        ? {
            held: false,
            reason: "toolUse",
            content: [
              {
                type: "toolCall",
                id: `home-direct-${homeModelCalls}`,
                name: homeModelCalls === 1 ? "read" : "apply_patch",
                arguments:
                  homeModelCalls === 1
                    ? { path: "daily.txt" }
                    : {
                        patch:
                          "*** Begin Patch\n*** Update File: daily.txt\n@@\n-before\n+after\n*** End Patch",
                      },
              },
            ],
          }
        : {
            held: false,
            reason: "stop",
            content: [{ type: "text", text: "HOME_DIRECT_FILES_OK" }],
          };
    }
    // The escalation leg reuses the hook project's Session, so its history
    // also holds the earlier leg's prompt: test the later prompt first.
    if (
      escalationCode !== undefined &&
      JSON.stringify(context).includes("Prove the approved Git hook PATH")
    ) {
      escalationModelCalls += 1;
      // One call for the run nobody can answer, two for the attended turn.
      return escalationModelCalls < 3
        ? {
            held: false,
            reason: "toolUse",
            content: [
              {
                type: "toolCall",
                id: `escalated-hook-path-call-${escalationModelCalls}`,
                name: "execute",
                arguments: { code: escalationCode },
              },
            ],
          }
        : {
            held: false,
            reason: "stop",
            content: [{ type: "text", text: "ESCALATION_PROOF_OK" }],
          };
    }
    if (
      hookCode !== undefined &&
      JSON.stringify(context).includes("Prove the Git hook PATH")
    ) {
      hookModelCalls += 1;
      return hookModelCalls === 1
        ? {
            held: false,
            reason: "toolUse",
            content: [
              {
                type: "toolCall",
                id: "hook-path-call",
                name: "execute",
                arguments: { code: hookCode },
              },
            ],
          }
        : {
            held: false,
            reason: "stop",
            content: [{ type: "text", text: "HOOK_PROOF_OK" }],
          };
    }
    modelCalls += 1;
    return {
      held: modelCalls === 2,
      reason: "stop",
      content: [{ type: "text", text: answer }],
    };
  }
  const localEntry = import.meta.resolve("@fungi.computer/truffle");
  await mock.module(new URL("./local-models.js", localEntry).href, () => ({
    listPrivateModels: () => ({
      failures: [],
      models: [
        {
          providerId: model.provider,
          providerName: "Fixture",
          id: model.id,
          name: model.name,
          reasoning: [],
        },
      ],
    }),
    openPrivateModels: async () => ({
      getModel: () => model,
      getProvider: () => ({ id: model.provider, name: "Fixture" }),
      checkAuth: async () => ({ type: "oauth", source: "Fixture login" }),
      streamSimple: (_selected, context) => {
        const reply = fixtureReply(context);
        if (reply.held) heldRun.resolve();
        const message = {
          role: "assistant",
          content: reply.content,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 1,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: reply.reason,
          timestamp: Date.now(),
        };
        return {
          async *[Symbol.asyncIterator]() {
            if (reply.held) await releaseRun.promise;
            yield {
              type: "done",
              reason: message.stopReason,
              message: await Promise.resolve(message),
            };
          },
          result: () => Promise.resolve(message),
        };
      },
    }),
  }));
  const { runPrivateLocalService, stopPrivateLocalService } = await import(
    new URL("./private-local-service-listener.js", localEntry).href
  );
  stopService = stopPrivateLocalService;
  const { openPrivateLocalRuntimeHost } = await import(
    new URL("./private-local-runtime-host.js", localEntry).href
  );
  process.stderr.write("Installed CLI proof: start Local service\n");
  serviceRun = runPrivateLocalService(serviceDirectory, (options) =>
    openPrivateLocalRuntimeHost({
      ...options,
      providerId: model.provider,
      modelId: model.id,
    }),
  ).finally(() => {
    serviceSettled = true;
  });
  await Promise.race([
    (async () => {
      for (
        let attempt = 0;
        attempt < 100 && (await manager.status()) === undefined;
        attempt += 1
      )
        await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(
        await manager.status(),
        "persistent Local service did not start",
      );
    })(),
    serviceRun.then(() => {
      throw new Error("persistent Local service exited before it was ready");
    }),
  ]);
  const result = await invoke(["run", "Prove the installed client."]);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /INSTALLED_CLI_OK/u);
  owner = await manager.connect({ invocationRoot: root });
  const snapshot = await owner.session.read();
  assert.equal(snapshot.activity.queue.state, "idle");
  assert.equal(snapshot.pending.prompts.length, 0);
  assert(
    snapshot.messages.some(
      ({ value }) =>
        value.role === "assistant" &&
        value.content.some(
          (part) => part.type === "text" && part.text === answer,
        ),
    ),
  );
  await owner.close();
  assert.ok(
    await manager.status(),
    "closing the client must keep service alive",
  );
  reopened = await manager.connect({ invocationRoot: root });
  assert.equal(reopened.sessionId, owner.sessionId);
  assert.equal((await reopened.session.read()).activity.queue.state, "idle");
  const { proveServiceRecovery } = await import("./service-recovery.proof.mjs");
  process.stderr.write("Installed CLI proof: service recovery\n");
  await proveServiceRecovery({
    manager,
    root,
    owner: reopened,
    started: heldRun.promise,
    release: releaseRun.resolve,
  });

  await reopened.close();
  reopened = undefined;
  const homeProject = join(root, "home-project");
  await mkdir(homeProject);
  await writeFile(join(homeProject, "daily.txt"), "before\n");
  const homeResult = await invoke([
    "run",
    "-C",
    homeProject,
    "Prove Home direct files",
  ]);
  assert.equal(homeResult.exit, 0, homeResult.stderr);
  assert.match(homeResult.stdout, /HOME_DIRECT_FILES_OK/u);
  assert.equal(
    await readFile(join(homeProject, "daily.txt"), "utf8"),
    "after\n",
  );
  assert.equal(homeModelCalls, 3);
  const repository = join(root, "hook-project");
  const remote = join(root, "hook-remote.git");
  const toolchain = join(root, "client-toolchain");
  const hookMarker = join(root, "hook-ran.txt");
  await mkdir(repository);
  await mkdir(toolchain);
  function git(args, cwd = root) {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  git(["init", "-q", "--bare", remote]);
  git(["init", "-q", repository]);
  await writeFile(join(repository, "fixture.txt"), "fixture\n");
  git(["add", "fixture.txt"], repository);
  git(
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-qm",
      "fixture",
    ],
    repository,
  );
  git(["remote", "add", "origin", remote], repository);
  const hook = join(repository, ".git", "hooks", "pre-push");
  await writeFile(hook, "#!/bin/sh\npnpm --version\n");
  await chmod(hook, 0o755);
  const pnpm = join(toolchain, "pnpm");
  await writeFile(pnpm, `#!/bin/sh\nprintf fixture-pnpm > '${hookMarker}'\n`);
  await chmod(pnpm, 0o755);
  hookCode =
    'async () => await env.computers.local.exec({command:"git push origin HEAD"})';
  const hookResult = await invoke(
    // Workspace mode hides this fixture's remote and toolchain (the private
    // /tmp the sandbox gives a command) and makes Git writes an approval;
    // the proof is about the PATH a hook sees, so it runs without a sandbox.
    ["run", "--yolo", "-C", repository, "Prove the Git hook PATH"],
    {
      PATH: `${toolchain}:/usr/bin:/bin`,
    },
  );
  assert.equal(hookResult.exit, 0, hookResult.stderr);
  assert.match(hookResult.stdout, /HOOK_PROOF_OK/u);
  assert.equal(await readFile(hookMarker, "utf8"), "fixture-pnpm");
  assert.equal(
    git([
      "--git-dir",
      remote,
      "for-each-ref",
      "--format=%(objectname)",
      "refs/heads",
    ]),
    git(["rev-parse", "HEAD"], repository),
  );
  assert.equal(git(["status", "--short"], repository), "");
  assert.equal(hookModelCalls, 2);

  // The default flow, Workspace: `fungi run` cannot ask, so it stops its turn
  // and says why. A person who opens the folder approves the same command
  // through the Session's own approval command, then it runs unsandboxed.
  await rm(hookMarker);
  escalationCode = `async () => {
    const request = { command: "git push origin HEAD:refs/heads/escalated" };
    const first = await env.computers.local.exec(request);
    if (first.exitCode === 0) return first;
    return await env.computers.local.exec({
      ...request,
      escape: { justification: "Push the fixture branch and run its hook" },
    });
  }`;
  const unattended = await invoke(
    [
      "run",
      "--workspace",
      "-C",
      repository,
      "Prove the approved Git hook PATH",
    ],
    { PATH: `${toolchain}:/usr/bin:/bin` },
  );
  assert.equal(unattended.exit, 1, unattended.stdout);
  assert.match(
    unattended.stderr,
    /needs your approval: git push origin HEAD:refs\/heads\/escalated/u,
  );
  assert.match(unattended.stderr, /fungi run --yolo/u);
  assert.equal(escalationModelCalls, 1);
  const approvers = createPrivateLocalServiceManager({
    directory: serviceDirectory,
    executionPath: capturePrivateLocalExecPath(
      `${toolchain}:/usr/bin:/bin`,
      process.cwd(),
    ),
  });
  const approver = await approvers.connect({
    invocationRoot: repository,
    mode: "workspace",
  });
  const approverWatch = await approver.session.watch();
  try {
    const forms = bindSessionExtension(
      approver.session,
      mcpFormApprovalContract,
    );
    // The run stopped its turn: nothing waits for an answer behind its exit.
    let settled = await approver.session.read();
    for (
      let attempt = 0;
      attempt < 100 && settled.activity.queue.state !== "idle";
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      settled = await approver.session.read();
    }
    assert.equal(settled.activity.queue.state, "idle");
    const { commandId } = await approver.session.command({
      type: "prompt",
      delivery: "followUp",
      requestId: "approved-hook-path",
      text: "Prove the approved Git hook PATH",
    });
    const form = await (async () => {
      for await (const frame of approverWatch.changes) {
        if (frame.kind !== "update") continue;
        const view = forms.view(frame);
        if (view.status === "running" && view.value?.pending[0] !== undefined)
          return view.value.pending[0];
      }
      throw new Error("Session closed before an approval was requested");
    })();
    assert.equal(form.approval.record.module, "computer");
    assert.equal(form.approval.record.operation, "exec");
    assert.equal(form.approval.canAnswer, true);
    // Nothing escaped yet: only the approved run may leave the marker.
    await rm(hookMarker, { force: true });
    assert.equal(
      git(["--git-dir", remote, "for-each-ref", "refs/heads/escalated"]),
      "",
    );
    assert.equal(
      (
        await approver.session
          .extension(mcpFormApprovalContract.id)
          .call("answer", {
            id: form.id,
            decision: "approve",
            expectedRevision: form.approval.record.revision,
            fingerprint: form.approval.fingerprint,
          })
      ).kind,
      "answered",
    );
    const settlement = await approver.session.readSettlement(commandId, {
      timeoutMs: 30_000,
    });
    assert.equal(settlement?.terminal.outcome, "completed");
    assert.match(
      JSON.stringify((await approver.session.read()).messages.at(-1)),
      /ESCALATION_PROOF_OK/u,
    );
  } finally {
    await approverWatch.close();
    await approver.close();
  }
  assert.equal(
    await readFile(hookMarker, "utf8"),
    "fixture-pnpm",
    "the approved command keeps the client PATH, so the hook found its toolchain",
  );
  assert.equal(
    git([
      "--git-dir",
      remote,
      "for-each-ref",
      "--format=%(objectname)",
      "refs/heads/escalated",
    ]),
    git(["rev-parse", "HEAD"], repository),
  );
  assert.equal(escalationModelCalls, 3);
  report = {
    measurements,
    loadBefore,
    loadAfter: loadavg(),
    ownerClosed: true,
    homeDirectTools: { read: "passed", apply_patch: "passed" },
    provider: "deterministic fixture; no live model call",
  };
} catch (cause) {
  failure = cause;
}
releaseRun.resolve();
const cleanupFailures = [];
for (const close of [
  () => reopened?.close(),
  () => owner?.close(),
  async () => {
    if (serviceRun === undefined) return;
    // A rejected listener has already left, so only a running one is stopped,
    // through its own handle: a process-wide signal would reach signal-exit,
    // re-signal this proof and hide the failure.
    process.stderr.write(
      "Installed CLI proof: collect Local service shutdown\n",
    );
    if (!serviceSettled) assert.equal(stopService?.(serviceDirectory), true);
    await serviceRun;
    assert.equal(
      await manager.status(),
      undefined,
      "in-process shutdown removes service discovery after draining its owners",
    );
  },
]) {
  try {
    await close();
  } catch (cause) {
    cleanupFailures.push(cause);
  }
}
// Preserve disposable data if shutdown could not be collected.
if (cleanupFailures.length === 0)
  await rm(root, { recursive: true, force: true });
await isolated.cleanup();
if (failure !== undefined || cleanupFailures.length > 0)
  throw new AggregateError(
    failure === undefined ? cleanupFailures : [failure, ...cleanupFailures],
    "Installed CLI proof or cleanup failed",
  );
// The in-process service logs to this stdout too, so the result is its last line.
process.stdout.write(`${JSON.stringify(report)}\n`);
