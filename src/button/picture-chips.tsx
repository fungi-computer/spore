import { useEffect, useMemo, useRef, type RefObject } from "react";
import { basename } from "node:path";
import { PasteEvent, type TextareaRenderable } from "@opentui/core";
import { fitFooterCaption } from "./footer-layout.js";
import type { TuiPresentation } from "./presentation.js";
import { terminalText } from "./terminal-text.js";
import { useToast } from "./toast.js";
import { createWhistleInteractionHost } from "@fungi.computer/whistle/interaction";
import { InteractionView } from "./interaction-dialog.js";
import type { DialogController, DialogHandle } from "./dialog.js";
import {
  createPictureAttachments,
  type DraftImage,
  type PictureAttachments,
} from "./pasted-images.js";

/** Bind the picture owner to the conversation's live draft and toasts. */
export function usePictureAttachments({
  draft,
  images,
  setImages,
  editor,
  seesImages,
  dialog,
  colors,
  recalled,
}: Readonly<{
  draft: string;
  images: readonly DraftImage[] | undefined;
  setImages: (images: readonly DraftImage[] | undefined) => void;
  editor: RefObject<TextareaRenderable>;
  seesImages: boolean;
  dialog: Pick<DialogController, "show">;
  colors: TuiPresentation["colors"];
  recalled: boolean;
}>): PictureAttachments {
  const toast = useToast();
  const recalledImages = useRef(new WeakSet<DraftImage>());
  const previousRecall = useRef(false);
  if (recalled && !previousRecall.current)
    for (const image of images ?? []) recalledImages.current.add(image);
  previousRecall.current = recalled;
  const state = useRef({
    draft,
    images,
    setImages,
    seesImages,
    toast,
    dialog,
    colors,
  });
  state.current = {
    draft,
    images,
    setImages,
    seesImages,
    toast,
    dialog,
    colors,
  };
  const reviewDialog = useRef<DialogHandle | undefined>(undefined);
  const pictures = useMemo(
    () =>
      createPictureAttachments({
        text: () => editor.current?.plainText ?? state.current.draft,
        images: () => state.current.images ?? [],
        setImages: (next) => {
          // Visible to the next read before React renders it.
          state.current.images = next;
          state.current.setImages(next);
        },
        insert: (text) => {
          editor.current?.handlePaste(new PasteEvent(Buffer.from(text)));
        },
        seesImages: () => state.current.seesImages,
        recalled: (image) => recalledImages.current.has(image),
        refuse: (message) => {
          state.current.toast.show({
            key: "tui-picture",
            variant: "error",
            message,
            duration: "until-dismissed",
          });
        },
        review: async (sources) => {
          const host = createWhistleInteractionHost({ title: "Send pictures" });
          const attempt = host.begin();
          const handle = state.current.dialog.show(
            (active) => (
              <InteractionView
                host={host}
                colors={state.current.colors}
                onClose={active.dismiss}
              />
            ),
            {
              onDismiss: () => {
                host.cancel();
              },
            },
          );
          reviewDialog.current = handle;
          try {
            // Unusual paths and saved pictures without source evidence need
            // review. Known routine-folder and clipboard pictures need the row.
            // Return alone always keeps the draft.
            for (const [index, source] of sources.entries()) {
              const accepted = await attempt.interaction.prompt({
                type: "confirmation",
                message: "Send this picture?",
                summary: terminalText(basename(source)),
                facts: [
                  {
                    label: "Picture",
                    value: `${String(index + 1)} of ${String(sources.length)}`,
                  },
                ],
                body: terminalText(source),
                confirmLabel: "Send picture",
                cancelLabel: "Keep draft",
                destructive: true,
              });
              if (!accepted) return false;
            }
            return true;
          } catch (cause) {
            if (attempt.interaction.signal.aborted) return false;
            throw cause;
          } finally {
            attempt.settle({ status: "handled" });
            handle.dismiss();
            if (reviewDialog.current === handle)
              reviewDialog.current = undefined;
          }
        },
      }),
    [editor],
  );
  useEffect(
    () => () => {
      pictures.close();
      reviewDialog.current?.dismiss();
    },
    [pictures],
  );
  return pictures;
}

/** One row naming each attached picture, with its own remove control. */
export function PictureChips({
  images,
  pictures,
  width,
  color,
}: Readonly<{
  images: readonly DraftImage[];
  pictures: PictureAttachments;
  width: number;
  color: TuiPresentation["colors"]["foreground"];
}>) {
  if (images.length === 0) return null;
  // Each chip also takes " ×" and two cells of gap.
  const nameWidth = Math.max(1, Math.floor(width / images.length) - 4);
  return (
    <box flexDirection="row" height={1} flexShrink={0} gap={2} paddingX={1}>
      {images.map((image, index) => (
        <text
          key={`${String(index)}:${pictures.name(image, index)}`}
          fg={color}
          attributes={2}
          wrapMode="none"
          flexShrink={0}
          selectable={false}
          onMouseDown={() => {
            pictures.remove(index);
          }}
        >
          {fitFooterCaption(
            terminalText(pictures.name(image, index)),
            nameWidth,
          )}{" "}
          ×
        </text>
      ))}
    </box>
  );
}
