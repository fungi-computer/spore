import { createUpdateLifecycle } from "../src/update-lifecycle.js";
import { expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import {
  installTuiUpdateLifecycle,
  renderTuiConnecting,
} from "../src/frame-renderer.js";
import * as notifications from "../src/update-notifications.js";

test("the production frame mounts one update watcher and renders lifecycle progress without another watcher", async () => {
  let notify: ((notice: notifications.UpdateNotification) => void) | undefined;
  let mounts = 0;
  let closed = 0;
  const watch = spyOn(notifications, "watchFungiUpdates").mockImplementation(
    (listener) => {
      mounts++;
      notify = listener;
      return () => {
        closed++;
      };
    },
  );
  const setup = await testRender(<box />, { width: 80, height: 20 });
  const root = createRoot(setup.renderer);
  const lifecycle = createUpdateLifecycle(() => true);
  installTuiUpdateLifecycle(root, lifecycle);
  try {
    act(() => {
      renderTuiConnecting(root);
    });
    act(() => {
      renderTuiConnecting(root);
    });
    expect(mounts).toBe(1);
    act(() => {
      notify?.({ kind: "restart", version: "1.1.0" });
    });
    await act(async () => {
      await setup.waitForFrame((frame) => frame.includes("Restart to update"));
    });
    const lines = setup.captureCharFrame().split("\n");
    const y = lines.findIndex((line) => line.includes("Restart to update"));
    const x = (lines[y] ?? "").indexOf("Restart to update");
    await act(async () => {
      await setup.mockMouse.click(x, y);
    });
    await act(async () => {
      await setup.waitForFrame((frame) =>
        frame.includes("Restarting to update"),
      );
    });
    expect(lifecycle.read().kind).toBe("checking");
    expect(closed).toBe(0);
  } finally {
    act(() => {
      root.unmount();
      setup.renderer.destroy();
    });
    watch.mockRestore();
  }
  expect(closed).toBe(1);
});

test("a production lifecycle has one owner before the first render", async () => {
  const setup = await testRender(<box />, { width: 80, height: 20 });
  const root = createRoot(setup.renderer);
  const render = spyOn(root, "render");
  const lifecycle = createUpdateLifecycle();
  try {
    installTuiUpdateLifecycle(root, lifecycle);
    installTuiUpdateLifecycle(root, lifecycle);
    expect(() => {
      installTuiUpdateLifecycle(root, createUpdateLifecycle());
    }).toThrow("already owns an update lifecycle");
    expect(render).not.toHaveBeenCalled();
  } finally {
    render.mockRestore();
    act(() => {
      root.unmount();
      setup.renderer.destroy();
    });
  }
});
