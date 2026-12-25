import assert from "node:assert/strict";
import { test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  asCliFailure,
  combinedCliFailure,
  joinedFailure,
} from "../src/cli-failure.js";
import { runTuiEffect } from "../src/effect-boundary.js";

const denied = new Error("The folder is read-only");
const cleanup = new Error("close failed");

test("several failures name the first real reason and keep all of them", () => {
  const joined = combinedCliFailure(denied, [cleanup]);
  assert(joined instanceof AggregateError);
  assert.equal(joined.message, "The folder is read-only");
  assert.equal(joined.cause, denied);
  assert.deepEqual(joined.errors, [denied, cleanup]);
});

test("a failure without words does not hide the next reason", () => {
  assert.equal(
    joinedFailure([new Error(""), denied], "It failed").message,
    "The folder is read-only",
  );
  assert.equal(
    joinedFailure([new Error(""), new Error(" ")], "It failed").message,
    "It failed",
  );
});

test("a stand-in for a thrown non-Error does not hide a real reason", () => {
  const standIn = asCliFailure({ code: 7 }, "TUI operation failed");
  const joined = joinedFailure([standIn, denied], "It failed");
  assert.equal(joined.message, "The folder is read-only");
  assert.equal(joined.cause, denied);
  assert.equal(
    joinedFailure([standIn, new Error("")], "It failed").message,
    "TUI operation failed",
  );
});

test("a single failure stays the same error", () => {
  assert.equal(combinedCliFailure(denied, []), denied);
});

test("an operation that also fails its cleanup names the operation's reason", async () => {
  await assert.rejects(
    runTuiEffect(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Effect.die(cleanup));
          return yield* Effect.fail(denied);
        }),
      ),
    ),
    /The folder is read-only/u,
  );
});
