import { expect, test } from "bun:test";
import { sessionStateLabel } from "../src/panes/conversation/session-state-label.js";
import {
  userFacingCause,
  turnFailureHint,
} from "../src/panes/conversation/user-facing-cause.js";

test("diagnostic codes never reach the user", () => {
  const sentence =
    "No signed-in model provider is available. Use your own ChatGPT subscription: /login in a Session, or fungi login --provider openai --auth-type oauth in the CLI. An API key or an extension's sign-in works too. For hosted Fungi: fungi login --provider fungi.";
  expect(userFacingCause(`model:rejected: ${sentence}`)).toBe(
    "No signed-in model provider is available.",
  );
  expect(userFacingCause("model:rejected: Model acquisition failed")).toBe(
    "The model couldn't start. Try /retry; if it keeps failing, run fungi doctor.",
  );
  expect(userFacingCause("model:rejected:")).not.toContain("model:rejected");
  expect(userFacingCause("Provider refused")).toBe("Provider refused");
  expect(userFacingCause(null)).toBe("The request did not complete.");
});

test("only a missing signed-in provider suggests signing in", () => {
  for (const sentence of [
    "Model acquisition failed",
    "Model acquisition failed.",
    "Couldn't read your saved sign-in; retry, or run fungi doctor.",
    "Turn provider is not registered; pick another model with /model.",
    "Offline model doesn't support high reasoning; pick another level with /model.",
  ]) {
    expect(userFacingCause(`model:rejected: ${sentence}`)).not.toContain(
      "/login",
    );
  }
  expect(
    userFacingCause(
      "model:rejected: Couldn't read your saved sign-in; retry, or run fungi doctor.",
    ),
  ).toBe("Couldn't read your saved sign-in; retry, or run fungi doctor.");
});

test("a bare acquisition failure offers retry and diagnostics, not login", () => {
  for (const sentence of [
    "Model acquisition failed",
    "Model acquisition failed.",
    "model:rejected: Model acquisition failed.",
    "model:rejected:",
  ]) {
    expect(userFacingCause(sentence)).toBe(
      "The model couldn't start. Try /retry; if it keeps failing, run fungi doctor.",
    );
  }
});

test("the status line leaves the stopped reason in the transcript", () => {
  const label = sessionStateLabel({
    kind: "error",
    cause: "model:rejected: No signed-in model provider is available.",
  });
  expect(label).toBe("failed");
});

test("retry and disconnect causes stay out of the status line", () => {
  expect(
    sessionStateLabel({
      kind: "retrying",
      cause: "model:unavailable: Try again.",
      attempt: 1,
      maxAttempts: 3,
      nextRetryAt: 2000,
    }),
  ).toBe("thinking");
  expect(
    sessionStateLabel({
      kind: "disconnected",
      cause: "session:closed: Connection lost.",
    }),
  ).toBe("failed");
});

test("a provider usage-limit diagnostic reaches the footer without a retry suggestion", () => {
  expect(
    userFacingCause("OpenAI usage limit reached on your ChatGPT subscription."),
  ).toBe("OpenAI usage limit reached on your ChatGPT subscription.");
  expect(
    userFacingCause(
      "Anthropic usage limit reached on your Claude subscription; resets at 14:30.",
    ),
  ).not.toContain("retry");
});

test("a bare area:reason code is a plain sentence, never the code", () => {
  expect(userFacingCause("instructions:rejected")).toBe(
    "Shiitake couldn't get ready to answer, so nothing ran. Try again. If it happens again, start a new conversation.",
  );
  // An unknown code is never hidden: the generic line carries it humanized.
  expect(userFacingCause("boundary:unheard-of")).toBe(
    "The request did not complete: boundary unheard of.",
  );
});

for (const provider of ["Anthropic", "OpenAI"]) {
  test(`${provider} refresh refusal offers login without another failing retry`, () => {
    const sentence = `Your ${provider} sign-in has expired. Run /login to sign in again.`;
    const diagnostic = `model:rejected: ${sentence}`;
    expect(userFacingCause(diagnostic)).toBe(sentence);
    expect(turnFailureHint(diagnostic, undefined)).toBe(
      "/login · sign in again",
    );
    expect(
      turnFailureHint(
        `model:rejected: ${provider} sign-in refresh timed out. Try again.`,
        undefined,
      ),
    ).toContain("/retry");
    expect(
      turnFailureHint(
        `model:rejected: Couldn't reach ${provider} to refresh your sign-in. Check your connection and try again.`,
        undefined,
      ),
    ).not.toContain("/login");
  });
}

test("a used-up account points to another model or account, never to a plain retry", () => {
  for (const cause of [
    "model:rejected: OpenAI usage limit reached on your ChatGPT subscription.",
    "Anthropic usage limit reached.",
  ]) {
    const hint = turnFailureHint(cause, "failed");
    expect(hint).toContain("/model");
    expect(hint).toContain("/login");
    expect(hint).not.toContain("/retry");
  }
  const credit = turnFailureHint("Add credits to Garden", "failed");
  expect(credit).toContain("/retry after adding credit");
  expect(credit).toContain("/model");
});

test("an expired Fungi sign-in asks for a new one", () => {
  expect(
    turnFailureHint("Sign in to Fungi again to use models", "failed"),
  ).toBe("/login · sign in again");
});

test("a bare OAuth HTTP refusal does not require replacing a saved login", () => {
  for (const status of [401, 403]) {
    const cause = `Couldn't refresh your OpenAI sign-in: the token endpoint returned HTTP ${String(status)}. Try again.`;
    expect(turnFailureHint(cause, "admission")).toContain("/retry");
    expect(turnFailureHint(cause, "admission")).not.toContain("/login");
  }
});
