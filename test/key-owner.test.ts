import { expect, test } from "bun:test";
import {
  giveKeys,
  noKeyPanels,
  questionArrived,
  settleKeys,
  type HeldKeys,
  type KeyOwner,
  type KeyPanels,
} from "../src/panes/conversation/key-owner.js";

const owners: readonly KeyOwner[] = [
  "message",
  "approval",
  "question",
  "plan",
  "attention",
];
const plan = {};
const both = [false, true];
/** Every set of parts that can be open together. */
const screens = both.flatMap((approval) =>
  both.flatMap((question) =>
    both.flatMap((open) =>
      both.flatMap((attention) =>
        both.map((draft): KeyPanels => ({
          approvals: approval ? ["a"] : [],
          approval: approval ? "a" : undefined,
          question: question ? "q" : undefined,
          requests: 0,
          plan: open ? plan : undefined,
          attention,
          draft,
        })),
      ),
    ),
  ),
);
const present = (owner: KeyOwner, now: KeyPanels) =>
  owner === "message" ||
  (owner === "approval" && now.approval !== undefined) ||
  (owner === "question" && now.question !== undefined) ||
  (owner === "plan" && now.plan !== undefined) ||
  (owner === "attention" && now.attention);

test("from every screen to every other, exactly one part that is on screen has the keys", () => {
  for (const before of screens)
    for (const owner of owners.filter((entry) => present(entry, before)))
      for (const now of screens) {
        const next = settleKeys({ owner, panels: before }, now);
        expect(present(next.owner, now)).toBe(true);
        // Settling twice changes nothing: a render loop cannot start here.
        expect(settleKeys(next, now)).toBe(next);
      }
});

test("no request takes the keys by arriving, whatever else is open", () => {
  for (const before of screens.filter(({ approval }) => approval === undefined))
    for (const owner of owners.filter((entry) => present(entry, before))) {
      const now = { ...before, approvals: ["a"], approval: "a" };
      expect(settleKeys({ owner, panels: before }, now).owner).not.toBe(
        "approval",
      );
    }
});

test("an open Plan panel loses the keys to a new request and never takes the card's", () => {
  for (const before of screens.filter((screen) => screen.plan !== undefined)) {
    const held: HeldKeys = { owner: "plan", panels: before };
    const arrived = settleKeys(held, {
      ...before,
      approvals: [...before.approvals, "new"],
      approval: before.approval ?? "new",
    });
    expect(arrived.owner).not.toBe("plan");
    const onCard = giveKeys(arrived, "approval");
    expect(onCard.owner).toBe("approval");
    // A redraw of the open panel, a draft, or another request moves nothing.
    for (const change of [
      { draft: !before.draft },
      { attention: !before.attention },
      { approvals: [...onCard.panels.approvals, "later"] },
    ])
      expect(settleKeys(onCard, { ...onCard.panels, ...change }).owner).toBe(
        "approval",
      );
  }
});

test("a panel the person opens gets the keys, and gives them back when it closes", () => {
  for (const before of screens) {
    const opened = settleKeys(
      { owner: "message", panels: before },
      { ...before, plan: {} },
    );
    expect(opened.owner).toBe("plan");
    expect(
      settleKeys(opened, { ...opened.panels, plan: undefined }).owner,
    ).not.toBe("plan");
  }
});

test("the next request is a new card without the keys; stepping between requests keeps them", () => {
  const two: KeyPanels = {
    ...noKeyPanels,
    approvals: ["a", "b"],
    approval: "a",
  };
  const held: HeldKeys = { owner: "approval", panels: two };
  expect(settleKeys(held, { ...two, approval: "b" }).owner).toBe("approval");
  expect(
    settleKeys(held, { ...two, approvals: ["b"], approval: "b" }).owner,
  ).toBe("message");
});

test("a new question gets the keys after its first second, unless someone types", () => {
  const empty: HeldKeys = { owner: "message", panels: noKeyPanels };
  const asks: KeyPanels = { ...noKeyPanels, question: "q" };
  const arrived = settleKeys(empty, asks);
  expect(arrived.owner).toBe("message");
  expect(questionArrived(arrived).owner).toBe("question");
  // Something typed in that second keeps the keys in the message for good.
  const typed = settleKeys(arrived, { ...asks, draft: true });
  expect(questionArrived(settleKeys(typed, asks)).owner).toBe("message");
  // Asking to answer hands them over at once.
  expect(settleKeys(arrived, { ...asks, requests: 1 }).owner).toBe("question");
  // The next question keeps the keys the one before it had.
  expect(
    settleKeys(questionArrived(arrived), { ...asks, question: "next" }).owner,
  ).toBe("question");
});

test("the keys only go to a part that is on screen", () => {
  for (const panels of screens)
    for (const owner of owners) {
      const given = giveKeys({ owner: "message", panels }, owner);
      expect(given.owner).toBe(present(owner, panels) ? owner : "message");
    }
});
