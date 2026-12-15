import {
  humanizedCode,
  knownCauseSentence,
  splitDiagnosticCode,
} from "@fungi.computer/parakeet/headless";

const modelStartFailure =
  "The model couldn't start. Try /retry; if it keeps failing, run fungi doctor.";
const acquisitionFailure = /^model acquisition failed\.?$/iu;
/** Terminal wording for codes whose fix is a command; the rest are Parakeet's table. */
const terminalCodes: ReadonlyMap<string, string> = new Map([
  ["model:rejected", modelStartFailure],
]);

const genericCause = "The request did not complete.";

/** Plain text for a stopped Session or run: never the internal diagnostic code. */
export function userFacingCause(cause: string | null | undefined): string {
  const trimmed = (cause ?? "").trim();
  if (acquisitionFailure.test(trimmed)) return modelStartFailure;
  const parts = splitDiagnosticCode(trimmed);
  if (parts === undefined) return trimmed === "" ? genericCause : trimmed;
  const { code, rest } = parts;
  if (
    code === "model:rejected" &&
    rest.startsWith("No signed-in model provider is available.")
  )
    return "No signed-in model provider is available.";
  const known = terminalCodes.get(code) ?? knownCauseSentence(code);
  if (rest === "" || (known !== undefined && acquisitionFailure.test(rest)))
    // An unknown code is shown humanized, never hidden.
    return (
      known ?? `${genericCause.replace(/\.$/u, "")}: ${humanizedCode(code)}.`
    );
  return rest;
}

/** Whether the provider needs new credentials before another turn can work. */
export function failureNeedsLogin(cause: string): boolean {
  return (
    cause.includes("No signed-in model provider") ||
    /\b(?:401|403)\b/u.test(cause)
  );
}

/** Recovery follows the cause: credentials must change before retrying authentication failures. */
export function turnFailureHint(
  cause: string,
  failure: string | undefined,
): string {
  if (cause.includes("No signed-in model provider"))
    return "/login · connect a model";
  if (failureNeedsLogin(cause)) return "/login · sign in again";
  return failure === "admission"
    ? "/retry · or edit and submit the draft"
    : "/retry · /continue · or type a new instruction";
}
