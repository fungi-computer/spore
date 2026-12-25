import { joinedFailure } from "@fungi.computer/truffle/failure";

export {
  asFailure as asCliFailure,
  joinedFailure,
} from "@fungi.computer/truffle/failure";

export function combinedCliFailure(
  initiating: Error | undefined,
  cleanupFailures: readonly Error[],
) {
  return joinedFailure(
    initiating === undefined
      ? cleanupFailures
      : [initiating, ...cleanupFailures],
    "Local TUI execution and cleanup failed",
  );
}
