import { expect, spyOn, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui";
import { nameAltPunctuation } from "../src/button/alt-punctuation.js";

test("Esc directly before a slash prints no error over the screen", async () => {
  const { renderer } = await createTestRenderer({ width: 40, height: 5 });
  const keymap = createDefaultOpenTuiKeymap(renderer);
  let ran = 0;
  keymap.registerLayer({
    target: renderer.root,
    commands: [
      {
        name: "slash",
        run: () => {
          ran += 1;
        },
      },
    ],
    bindings: [{ key: "alt+/", cmd: "slash" }],
  });
  const detach = nameAltPunctuation(renderer.keyInput);
  const printed = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    renderer.stdin.emit("data", Buffer.from("\u001b/"));
    await Bun.sleep(30);
    expect(printed).not.toHaveBeenCalled();
    expect(ran).toBe(1);
  } finally {
    printed.mockRestore();
    detach();
    renderer.destroy();
  }
});
