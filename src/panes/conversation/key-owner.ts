/**
 * The one part of the conversation that has the keys. A dialog and an unfocused
 * pane sit above all of them and pause whichever it is.
 */
export type KeyOwner =
  "message" | "approval" | "question" | "plan" | "attention";

/** What is on screen now, as far as the keys are concerned. */
export type KeyPanels = Readonly<{
  /** Every request waiting for approval, by its card's key. */
  approvals: readonly string[];
  /** The one on the card. */
  approval: string | undefined;
  /** The Agent's question in front, when one asks. */
  question: string | undefined;
  /** Counts each time the person asked to answer the question. */
  requests: number;
  /** The open panel, a new object each time the person opens one. */
  plan: object | undefined;
  /** A row waits for attention. */
  attention: boolean;
  /** The person is writing a message. */
  draft: boolean;
}>;

/** Who has the keys, and the screen that was decided for. */
export type HeldKeys = Readonly<{
  owner: KeyOwner;
  panels: KeyPanels;
  /** A question just appeared: it gets the keys when its first second passes untyped. */
  arriving?: boolean;
}>;

/** The keys before anything is on screen. */
export const noKeyPanels: KeyPanels = {
  approvals: [],
  approval: undefined,
  question: undefined,
  requests: 0,
  plan: undefined,
  attention: false,
  draft: false,
};

function decide({ owner, panels: before }: HeldKeys, now: KeyPanels): KeyOwner {
  const { approval, question } = now;
  // The person asked for it: that always gets the keys.
  if (now.plan !== undefined && now.plan !== before.plan) return "plan";
  if (question !== undefined && now.requests !== before.requests)
    return "question";
  const resting = question !== undefined && !now.draft ? "question" : "message";
  // A new request never takes the keys, but it ends a panel's hold on them.
  if (
    owner === "plan" &&
    now.approvals.some((key) => !before.approvals.includes(key))
  )
    return resting;
  // The question after one that had the keys keeps them. Any other new one
  // leaves them to the message for a moment.
  if (question !== undefined && question !== before.question)
    return (owner === "approval" && approval !== undefined) ||
      owner === "question"
      ? owner
      : "message";
  switch (owner) {
    case "approval":
      // The next request is a new card. Only moving between them keeps the keys.
      return approval === undefined ||
        (approval !== before.approval &&
          !now.approvals.includes(before.approval ?? ""))
        ? "message"
        : owner;
    case "question":
      return question === undefined ? "message" : owner;
    case "plan":
      return now.plan === undefined ? resting : owner;
    case "attention":
      return now.attention ? owner : resting;
    case "message":
      return owner;
  }
}

const unchanged = (before: KeyPanels, now: KeyPanels) =>
  before.approval === now.approval &&
  before.question === now.question &&
  before.requests === now.requests &&
  before.plan === now.plan &&
  before.attention === now.attention &&
  before.approvals.length === now.approvals.length &&
  before.approvals.every((key, index) => key === now.approvals[index]);

/** Settle who has the keys for what is on screen now; the same value when nothing changed. */
export function settleKeys(held: HeldKeys, now: KeyPanels): HeldKeys {
  const typed = held.arriving === true && now.draft;
  if (unchanged(held.panels, now))
    return typed ? { ...held, arriving: false } : held;
  const owner = decide(held, now);
  const came =
    now.question !== undefined && now.question !== held.panels.question;
  return {
    owner,
    panels: now,
    arriving:
      owner === "message" &&
      now.question !== undefined &&
      !now.draft &&
      (came || held.arriving === true),
  };
}

/** The question's first second passed: it takes the keys nobody used. */
export function questionArrived(held: HeldKeys): HeldKeys {
  return held.arriving === true ? giveKeys(held, "question") : held;
}

/** Give the keys to a part that is on screen; anything else leaves them where they are. */
export function giveKeys(held: HeldKeys, to: KeyOwner): HeldKeys {
  const { panels } = held;
  const there =
    to === "message" ||
    (to === "approval" && panels.approval !== undefined) ||
    (to === "question" && panels.question !== undefined) ||
    (to === "plan" && panels.plan !== undefined) ||
    (to === "attention" && panels.attention);
  return there ? { owner: to, panels } : held;
}
