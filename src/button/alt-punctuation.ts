import type { CliRenderer, KeyEvent } from "@opentui/core";

/**
 * OpenTUI decodes Alt with a punctuation key (also Esc typed right before one,
 * for example `/` over a slow connection) as a key without a name. Its keymap
 * refuses such a key and prints the stack trace over the screen, so name it.
 * Returns the function that stops listening.
 */
export function nameAltPunctuation(
  keyInput: Pick<CliRenderer["keyInput"], "prependListener" | "off">,
): () => void {
  const name = (event: KeyEvent) => {
    const [escape, key, ...rest] = event.sequence;
    if (event.name !== "" || escape !== "\u001b" || rest.length > 0) return;
    if (key === undefined) return;
    event.name = key;
    event.meta = true;
  };
  keyInput.prependListener("keypress", name);
  return () => {
    keyInput.off("keypress", name);
  };
}
