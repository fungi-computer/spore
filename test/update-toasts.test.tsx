import { expect, test } from "bun:test";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { CopySurface } from "../src/button/copy-surface.js";
import { UpdateToasts, updateToast } from "../src/update-toasts.js";
import { createUpdateLifecycle } from "../src/update-lifecycle.js";
import type { UpdateNotification } from "../src/update-notifications.js";
import { pressDecodedKey } from "./native-readiness.js";

test("available updates keep the shared default duration; restart waits for explicit action", () => {
  const lifecycle = createUpdateLifecycle(() => true);
  expect(
    updateToast({ kind: "available", version: "1.1.0" }, lifecycle),
  ).toMatchObject({
    variant: "info",
    message: "Fungi 1.1.0 is available: run fungi update",
  });
  expect(
    updateToast({ kind: "installed", version: "1.1.0" }, lifecycle),
  ).toMatchObject({
    variant: "info",
    message: "Update installed: restart to update",
    duration: "until-dismissed",
    action: { label: "Restart to update", run: lifecycle.request },
  });
});

test("update facts use the shared toast and its restart action, then release the watcher", async () => {
  let notify: ((notice: UpdateNotification) => void) | undefined;
  let closed = false;
  let restarts = 0;
  const lifecycle = createUpdateLifecycle(() => true);
  lifecycle.subscribe(() => {
    if (lifecycle.read().kind === "checking") restarts++;
  });
  const setup = await testRender(
    <CopySurface>
      <UpdateToasts
        watch={(listener) => {
          notify = listener;
          return () => {
            closed = true;
          };
        }}
        lifecycle={lifecycle}
      />
    </CopySurface>,
    { width: 80, height: 20 },
  );
  try {
    act(() => {
      notify?.({ kind: "available", version: "1.1.0" });
    });
    await act(async () => {
      await setup.waitForFrame((frame) =>
        frame.includes("Fungi 1.1.0 is available: run fungi update"),
      );
    });
    // A lone Escape byte is ambiguous until the input parser's timeout flushes
    // it; await the real decoded keypress before the next notification.
    await pressDecodedKey(setup, () => {
      setup.mockInput.pressEscape();
    });
    expect(setup.captureCharFrame()).not.toContain("Fungi 1.1.0 is available");
    act(() => {
      notify?.({ kind: "restart", version: "1.1.0" });
    });
    await act(async () => {
      await setup.waitForFrame((frame) => frame.includes("Restart to update"));
    });
    // The shared card wraps its message beside the action at this width.
    expect(setup.captureCharFrame()).toContain("Update installed: restart to");
    const lines = setup.captureCharFrame().split("\n");
    const y = lines.findIndex((line) => line.includes("Restart to update"));
    const x = (lines[y] ?? "").indexOf("Restart to update");
    await act(async () => {
      await setup.mockMouse.click(x, y);
    });
    expect(restarts).toBe(1);
    expect(lifecycle.read().kind).toBe("checking");
    await act(async () => {
      await setup.waitForFrame(
        (frame) => !frame.includes("Update installed: restart to"),
      );
    });
  } finally {
    act(() => {
      setup.renderer.destroy();
    });
  }
  expect(closed).toBe(true);
});
