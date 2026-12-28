import {
  sandboxFullAccessNotice,
  savedFullAccessIgnoredNotice,
  otherPathKeptNotice,
} from "@fungi.computer/truffle";
import type { PrivateLocalServiceConnection } from "@fungi.computer/truffle/service";

export type TuiSandboxStatus = Awaited<
  ReturnType<PrivateLocalServiceConnection["sandboxStatus"]>
> &
  Pick<PrivateLocalServiceConnection, "otherPathKept">;
export type TuiSandboxSource = Readonly<{
  identity: string;
  read(signal: AbortSignal): Promise<TuiSandboxStatus>;
  setMode(mode: TuiSandboxStatus["mode"], signal: AbortSignal): Promise<void>;
  rules: Readonly<{
    list(signal: AbortSignal): Promise<readonly (readonly string[])[]>;
    remove(
      prefix: readonly string[],
      signal: AbortSignal,
    ): Promise<readonly (readonly string[])[]>;
  }>;
}>;

/** What a window says once at its start about how its commands will run. */
export function sandboxStartNotice(
  status: TuiSandboxStatus | undefined,
): readonly string[] | undefined {
  const mode = modeNotice(status);
  if (status?.otherPathKept !== true) return mode;
  return [...(mode ?? []), otherPathKeptNotice];
}

function modeNotice(
  status: TuiSandboxStatus | undefined,
): readonly string[] | undefined {
  if (status?.savedFullAccessIgnored === true)
    return [savedFullAccessIgnoredNotice];
  if (status?.mode !== "full-access" || !status.reason) return undefined;
  const { what, fix } = sandboxFullAccessNotice(status.reason);
  return [what, fix];
}
