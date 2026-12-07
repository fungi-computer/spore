import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { z } from "zod";
import { pathSchema } from "@fungi.computer/computer-contract";
import type { ComputerCreationInput } from "@fungi.computer/truffle";

/** Read only a regular file, with a bounded allocation even if it grows. */
async function readFile(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile())
      throw new Error(`${path}: expected a regular file`);
    const buffer = Buffer.alloc(maximum + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        size,
        buffer.length - size,
        null,
      );
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > maximum)
      throw new Error(`${path}: exceeds ${String(maximum)} bytes`);
    return buffer.subarray(0, size);
  } finally {
    await file.close();
  }
}

function pair(
  value: string,
  flag: string,
  notation = "NAME=VALUE",
): [string, string] {
  const separator = value.indexOf("=");
  if (separator <= 0) throw new Error(`${flag} requires ${notation}`);
  return [value.slice(0, separator), value.slice(separator + 1)];
}

type CreationOptions = Parameters<typeof readComputerCreateInput>[0];
type EnvironmentEntry = NonNullable<ComputerCreationInput["env"]>[string];

function environmentEntry(
  value: string,
  flag: string,
  secret: boolean,
): [string, EnvironmentEntry] {
  const [name, content] = pair(value, flag);
  if (
    !z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u)
      .safeParse(name).success
  )
    throw new Error(`${flag}: invalid environment variable name`);
  if (secret) {
    if (
      !z
        .string()
        .regex(/^[A-Za-z0-9_.:-]{1,128}$/u)
        .safeParse(content).success
    )
      throw new Error(
        `--secret-env ${name}: expected an existing Vault Connection ID, not a secret value`,
      );
    return [name, { secret: true, connectionId: content }];
  } else {
    if (content.includes("\0"))
      throw new Error(`--env ${name}: values cannot contain NUL`);
    return [name, { secret: false, value: content }];
  }
}

function readEnvironment(input: CreationOptions) {
  const entries = new Map<
    string,
    NonNullable<ComputerCreationInput["env"]>[string]
  >();
  for (const [flag, values, secret] of [
    ["--env", input.env, false],
    ["--secret-env", input.secrets, true],
  ] as const) {
    for (const value of values ?? []) {
      const [name, entry] = environmentEntry(value, flag, secret);
      if (entries.has(name))
        throw new Error(
          `Environment variable ${name} was supplied more than once`,
        );
      entries.set(name, entry);
    }
  }
  const env = Object.fromEntries(entries);
  if (entries.size > 100 || Buffer.byteLength(JSON.stringify(env)) > 65_536)
    throw new Error("Environment must have at most 100 entries and 64 KiB");
  return env;
}

async function readInitialFiles(cwd: string, values: readonly string[]) {
  const files: NonNullable<ComputerCreationInput["files"]> = [];
  if (values.length > 100)
    throw new Error("At most 100 initial files are allowed");
  let total = 0;
  for (const value of values) {
    const [source, path] = pair(value, "--file", "LOCAL=DESTINATION");
    if (
      !pathSchema.safeParse(path).success ||
      !path.startsWith("/workspace/") ||
      posix.normalize(path) !== path ||
      path.endsWith("/")
    )
      throw new Error(
        "--file destination must be a canonical file path under /workspace, at most 4096 characters",
      );
    if (
      files.some(
        (file) =>
          file.path === path ||
          file.path.startsWith(`${path}/`) ||
          path.startsWith(`${file.path}/`),
      )
    )
      throw new Error(
        `Initial file destination ${path} overlaps another destination`,
      );
    const content = await readFile(resolve(cwd, source), 131_072);
    total += content.length;
    if (total > 1_048_576)
      throw new Error("Initial files must total at most 1 MiB");
    files.push({
      path,
      content: content.toString("base64"),
      encoding: "base64",
    });
  }
  return files;
}

async function readSetupScript(cwd: string, path: string) {
  let setupScript: string;
  const content = await readFile(resolve(cwd, path), 65_536);
  try {
    setupScript = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch (cause) {
    throw new Error("--setup-file must contain valid UTF-8", { cause });
  }
  if (
    setupScript.length === 0 ||
    setupScript.length > 16_384 ||
    setupScript.includes("\0")
  )
    throw new Error(
      "--setup-file must contain 1 to 16384 characters without NUL",
    );
  return setupScript;
}

/** Decode CLI domain notation once, before creation or any retry. Values are never logged. */
export async function readComputerCreateInput(input: {
  cwd: string;
  env?: readonly string[] | undefined;
  secrets?: readonly string[] | undefined;
  files?: readonly string[] | undefined;
  setupFile?: string | undefined;
}): Promise<Pick<ComputerCreationInput, "env" | "files" | "setupScript">> {
  const env = readEnvironment(input);
  const files = await readInitialFiles(input.cwd, input.files ?? []);
  const result: Pick<ComputerCreationInput, "env" | "files" | "setupScript"> =
    {};
  if (Object.keys(env).length > 0) result.env = env;
  if (files.length > 0) result.files = files;
  if (input.setupFile !== undefined)
    result.setupScript = await readSetupScript(input.cwd, input.setupFile);
  return result;
}
