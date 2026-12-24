import {
  type ParakeetTimelineItem,
  type ParakeetToolCallView,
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
    cause.includes("sign-in has expired. Run /login to sign in again.") ||
    cause.includes("Sign in to Fungi again") ||
    (/\bHTTP 401\b/iu.test(cause) && !cause.includes("Couldn't refresh your "))
  );
}

/** Recovery follows the cause: credentials must change before retrying authentication failures. */
export function turnFailureHint(
  cause: string,
  failure: string | undefined,
  /** Whether the model that would answer now still lacks a sign-in. */
  signInRequired = true,
): string {
  if (failureNeedsFolder(cause)) return "";
  if (failureNeedsLogin(cause)) {
    if (cause.includes("No signed-in model provider"))
      return signInRequired
        ? "/login · connect a model"
        : "/retry · or type a new instruction";
    // A saved API key can be present and still refused.
    return signInRequired
      ? "/login · sign in again"
      : "/retry · or /login · sign in again";
  }
  // Asking the same account again cannot work before its limit resets.
  if (cause.includes("usage limit reached"))
    return "/model · choose another model · /login · use another account";
  if (cause.includes("Add credits to "))
    return "/retry after adding credit · /model · choose another model";
  return failure === "admission"
    ? "/retry · or edit and submit the draft"
    : "/retry · /continue · or type a new instruction";
}

/** The Local host's missing-root refusal needs another folder before retry. */
export function failureNeedsFolder(cause: string): boolean {
  return cause.startsWith("This conversation's folder was deleted: ");
}

// A sandbox diagnostic may carry a correlation reference after the recovery
// sentence. The conversation notice ends at the domain's recovery sentence.
function plainFolderNotice(message: string): string {
  const recovery =
    ". Your conversation is saved; open fungi in an existing folder to continue.";
  const end = message.lastIndexOf(recovery);
  return end < 0 ? message : message.slice(0, end + recovery.length);
}

/** Failed file operations retain their diagnostic in the typed result body. */
export function toolFolderNotice(
  call: ParakeetToolCallView,
): string | undefined {
  if (call.status !== "error") return undefined;
  const messages = [
    call.error,
    ...call.sections.flatMap((section) => {
      switch (section.kind) {
        case "excerpt":
        case "output":
          return section.lines.map((line) => line.text);
        case "matches":
          return section.matches.map((match) => match.text);
        case "text":
          return section.label === undefined ? section.lines : [];
        default:
          return [];
      }
    }),
  ];
  const message = messages.find(
    (message) => message !== undefined && failureNeedsFolder(message),
  );
  return message === undefined ? undefined : plainFolderNotice(message);
}

/** One conversation notice, whether deletion was found by a prompt or a tool. */
export function deletedFolderNotice(
  items: readonly ParakeetTimelineItem[],
): string | undefined {
  for (const item of items) {
    const messages =
      item.kind === "user_message"
        ? [item.error]
        : item.kind === "tool_group"
          ? item.calls.map(toolFolderNotice)
          : [];
    for (const message of messages)
      if (message !== undefined && failureNeedsFolder(message))
        return plainFolderNotice(message);
  }
  return undefined;
}
