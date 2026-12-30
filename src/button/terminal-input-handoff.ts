import {
  KeyEvent,
  PasteEvent,
  type KeyHandler,
  type TextareaRenderable,
} from "@opentui/core";
import {
  capturePicturePaste,
  type CapturedPicturePaste,
} from "./pasted-images.js";
import { maximumLocalImageInputBytes } from "@fungi.computer/truffle";

const maximumBufferedBytes = 256 * 1_024;
const overflowNotice =
  "Fungi could not keep all of your early input. Please paste it again.";

type BufferedInput =
  | Readonly<{ type: "key"; event: KeyEvent }>
  | Readonly<{
      type: "paste";
      event: PasteEvent;
      captured: CapturedPicturePaste | undefined;
    }>;

const isDraftKey = (key: KeyEvent) =>
  !key.ctrl &&
  !key.meta &&
  (key.name.length === 1 ||
    key.name === "space" ||
    key.name === "return" ||
    key.name === "kpenter" ||
    key.name === "linefeed" ||
    key.name === "backspace" ||
    key.name === "tab");

/** Retain terminal input while the composer is being mounted or restored. */
export function createTerminalInputHandoff(keyInput: KeyHandler) {
  let capturing = true;
  let bytes = 0;
  let pictureBytes = 0;
  let overflowed = false;
  const pending: BufferedInput[] = [];
  const hold = (size: number, input: BufferedInput) => {
    bytes += size;
    if (input.type === "paste")
      pictureBytes +=
        input.captured?.pictures?.reduce(
          (total, picture) => total + picture.bytes.byteLength,
          0,
        ) ?? 0;
    if (
      bytes > maximumBufferedBytes ||
      pictureBytes > maximumLocalImageInputBytes
    ) {
      overflowed = true;
      pending.length = 0;
      return;
    }
    if (!overflowed) pending.push(input);
  };
  const onKey = (key: KeyEvent) => {
    if (!capturing || !isDraftKey(key)) return;
    key.preventDefault();
    key.stopPropagation();
    hold(Buffer.byteLength(key.raw), { type: "key", event: new KeyEvent(key) });
  };
  const onPaste = (event: PasteEvent) => {
    if (!capturing) return;
    event.preventDefault();
    event.stopPropagation();
    if (overflowed) return;
    hold(event.bytes.byteLength, {
      type: "paste",
      event: new PasteEvent(event.bytes.slice(), event.metadata),
      captured: capturePicturePaste(new TextDecoder().decode(event.bytes)),
    });
  };
  keyInput.on("keypress", onKey);
  keyInput.on("paste", onPaste);
  return {
    capture: (text?: string, captured?: CapturedPicturePaste) => {
      capturing = true;
      if (text !== undefined)
        hold(Buffer.byteLength(text), {
          type: "paste",
          event: new PasteEvent(Buffer.from(text)),
          captured,
        });
    },
    pause: () => {
      capturing = false;
    },
    /** `takes` claims a paste the editor must not insert as text. */
    deliver: (
      editor: TextareaRenderable,
      takes?: (captured: CapturedPicturePaste) => boolean,
    ) => {
      capturing = false;
      editor.focus();
      if (overflowed) editor.setText(overflowNotice);
      else
        for (const item of pending) {
          if (item.type === "key") editor.handleKeyPress(item.event);
          else if (
            item.captured === undefined ||
            takes?.(item.captured) !== true
          )
            editor.handlePaste(item.event);
        }
      pending.length = 0;
      bytes = 0;
      pictureBytes = 0;
      overflowed = false;
    },
    close: () => {
      keyInput.off("keypress", onKey);
      keyInput.off("paste", onPaste);
      pending.length = 0;
    },
  };
}

export type TerminalInputHandoff = ReturnType<
  typeof createTerminalInputHandoff
>;
