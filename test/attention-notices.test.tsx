import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { destroyTestRenderer } from "./native-renderer-cleanup.js";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@fungi.computer/agar/query";
import { createWhistle } from "@fungi.computer/whistle";
import { localAccountOwner } from "@fungi.computer/truffle/login";
import { TuiFrame } from "../src/frame.js";
import {
  modelAccessQuery,
  effectiveModelQuery,
  type TuiModelSource,
} from "../src/button/model-query.js";
import { createTuiFixture } from "./fixture.js";
import { configuredModelAccess } from "./model-access-fixture.js";
import { waitForFrame } from "./native-readiness.js";

test("the empty conversation has one sign-in hint and clears it when credentials are restored", async () => {
  const fixture = createTuiFixture();
  const commands = createWhistle();
  const query = createQueryClient();
  let signedIn = false;
  const model = {
    providerId: "fungi",
    providerName: "Fungi",
    id: "fixture",
    name: "Fixture",
    reasoning: [],
  };
  const source: TuiModelSource = {
    identity: "attention-proof",
    account: {
      owner: localAccountOwner(
        {
          auth: () =>
            Promise.resolve(configuredModelAccess(signedIn ? [model] : [])),
        },
        () => [],
      ),
      host: "local",
      scope: "user",
      policy: { loginAllowed: () => true },
    },
    models: () => Promise.resolve({ models: [model], failures: [] }),
    effectiveModel: () =>
      Promise.resolve({
        agentName: "Shiitake",
        providerId: "fungi",
        providerName: "Fungi",
        modelId: "fixture",
        modelName: "Fixture",
        credential: { kind: signedIn ? "api_key" : "missing", source: "Fungi" },
        label: "Shiitake · Fixture · Fungi",
      }),
    modelPreference: {
      read: () => Promise.resolve(null),
      set: () => Promise.resolve(undefined),
    },
  };
  const setup = await testRender(
    <QueryClientProvider client={query}>
      <TuiFrame
        session={fixture.session}
        commands={commands}
        modelSource={source}
        initialTheme="mocha"
      />
    </QueryClientProvider>,
    { width: 160, height: 30 },
  );
  try {
    await waitForFrame(setup, (frame) =>
      frame.includes("Sign in to start: type /login"),
    );
    expect(setup.captureCharFrame()).not.toContain(
      "Use your own ChatGPT subscription",
    );
    signedIn = true;
    await act(async () => {
      await query.invalidateQueries({
        queryKey: modelAccessQuery(source, "fungi").queryKey,
      });
      await query.invalidateQueries({
        queryKey: effectiveModelQuery(source).queryKey,
      });
    });
    // Wait for account observation, then inspect the frame without relying on a timeout to hide the item.
    expect(
      await source.account.owner.access(new AbortController().signal),
    ).not.toEqual([]);
    await waitForFrame(
      setup,
      (frame) => !frame.includes("Sign in to start: type /login"),
    );
    expect(setup.captureCharFrame()).not.toContain(
      "Use your own ChatGPT subscription",
    );
  } finally {
    await destroyTestRenderer(setup);
    commands.close();
    query.clear();
    await fixture.waitForClose();
  }
});
