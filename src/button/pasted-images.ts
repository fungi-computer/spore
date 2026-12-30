import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promptImageCharacters } from "@fungi.computer/session-wire";
import type { PromptCommand } from "@fungi.computer/session-wire";
import {
  fitLocalImage,
  localImageHeader,
  localPromptImageBound,
  maximumLocalImageInputBytes,
  maximumLocalImagePixels,
} from "@fungi.computer/truffle";
import { createHostClipboard } from "@opentui/core";
import { parse } from "shell-quote";
import { z } from "zod";

/*
 * The one place a picture gets into the terminal's draft. A file or the
 * clipboard is read only because the person pasted or dropped its path or
 * pressed Ctrl+V: callers hand this a paste, never typed text. Nothing here is
 * logged.
 */

export type DraftImage = NonNullable<PromptCommand["images"]>[number];

// Only images admitted in this process have known sources. A saved image from
// an earlier client has no such evidence and must never acquire implicit trust.
const names = new WeakMap<DraftImage, string>();
const needsReview = new WeakSet<DraftImage>();

/** Unapproved and unknown-source pictures belong in memory, not a draft file. */
export function persistDraftPicture(image: DraftImage): boolean {
  return names.has(image) && !needsReview.has(image);
}

/** Pictures one message can take from a paste before each is unreadably small. */
const maximumPictures = 16;
const unreadable =
  "That file is not a picture Fungi can read (PNG, JPEG, GIF or WebP).";
const tooLarge = "That picture is larger than 16 MB.";
const blind = "This model cannot look at pictures. Pick one that can.";

/** Names that say "picture". The bytes, not the name, then say which type. */
const pictureName = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?)$/iu;
/** macOS puts these before AM/PM; a shell parser would split the path there. */
const hardSpaces = ["\u00a0", "\u202f"] as const;
const placeholders = ["\ue000", "\ue001"] as const;

function swap(
  text: string,
  from: readonly string[],
  to: readonly string[],
): string {
  return from.reduce(
    (result, mark, index) => result.replaceAll(mark, to[index] ?? mark),
    text,
  );
}

/** The absolute path one pasted word names, when it names a picture. */
function picturePath(word: string, home: string): string | undefined {
  let path = word;
  if (word.startsWith("file://")) {
    try {
      path = fileURLToPath(word);
    } catch (cause) {
      // Another computer's file URL, or not a URL at all: it stays text.
      if (cause instanceof Error) return undefined;
      throw cause;
    }
  } else if (word.startsWith("~/")) path = join(home, word.slice(2));
  return isAbsolute(path) && pictureName.test(path) ? path : undefined;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch (cause) {
    // Any reason it cannot be seen is named when it is read.
    if (cause instanceof Error) return false;
    throw cause;
  }
}

/** A line's words split on bare spaces, with only `\\ ` read as a space. */
const spaceEscaped = (line: string) =>
  line.split(/(?<!\\) +/u).map((word) => word.replaceAll("\\ ", " "));

/**
 * The files one line names, when every one of them is there: the whole line as
 * one path (kitty writes one a line, unescaped), else words whose spaces alone
 * are escaped (WezTerm).
 */
function existingPictures(
  line: string,
  home: string,
): readonly string[] | undefined {
  for (const words of [[line], spaceEscaped(line)]) {
    const paths = words.flatMap((word) => picturePath(word, home) ?? []);
    if (paths.length === words.length && paths.every(isFile)) return paths;
  }
  return undefined;
}

/** The words a shell would read, or undefined when it would not read them. */
function shellWords(text: string) {
  try {
    // `$NAME` stays as written: a pasted path is not a shell script.
    return parse(text, (name) => `$${name}`);
  } catch (cause) {
    // Pasted code such as `${a ? "b" : "c"}` is not shell: it is text.
    if (cause instanceof Error) return undefined;
    throw cause;
  }
}

/**
 * The picture paths a paste consists of, or undefined when it is anything else.
 * Lines naming existing files are taken as terminals that escape little write
 * them; otherwise the paste is read as shell words, as macOS terminals write a
 * drop.
 */
function pastedPicturePaths(
  pasted: string,
  home: string,
): readonly string[] | undefined {
  const lines = pasted
    .split(/[\r\n]+/u)
    .map((line) => line.replace(/^[ \t]+|[ \t]+$/gu, ""))
    .filter((line) => line !== "");
  if (lines.length === 0) return undefined;
  const found = lines.map((line) => existingPictures(line, home));
  if (found.every((paths) => paths !== undefined)) return found.flat();
  const words = shellWords(swap(lines.join("\n"), hardSpaces, placeholders));
  if (words === undefined) return undefined;
  const paths: string[] = [];
  for (const entry of words) {
    // Anything but a plain word is an operator, glob or comment.
    const word = z.string().safeParse(entry).data;
    if (word === undefined) return undefined;
    const path = picturePath(swap(word, placeholders, hardSpaces), home);
    if (path === undefined) return undefined;
    paths.push(path);
  }
  return paths.length === 0 ? undefined : paths;
}

/** A refusal whose message is the sentence the person reads. */
class PictureRefusal extends Error {
  override readonly name = "PictureRefusal";
}

export type Picture = Readonly<{
  name: string;
  bytes: Uint8Array;
  review: boolean;
}>;

export type PictureLocations = Readonly<{
  home: string;
  /** macOS's per-user temporary folder; other systems share theirs. */
  temporary?: string | undefined;
}>;

// OS user folders, not the client's storage HOME (a trial may isolate that).
const hostPictureLocations = (): PictureLocations => ({
  home: userInfo().homedir,
  temporary: process.platform === "darwin" ? tmpdir() : undefined,
});

/** Resolve aliases/symlinks before deciding whether a path is ordinary input. */
function inside(path: string, directory: string): boolean {
  try {
    const rest = relative(realpathSync(directory), path);
    return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
  } catch (cause) {
    if (cause instanceof Error) return false;
    throw cause;
  }
}

function routinePicture(path: string, locations: PictureLocations): boolean {
  if (
    ["Desktop", "Downloads", "Pictures"].some((folder) =>
      inside(path, join(locations.home, folder)),
    )
  )
    return true;
  // The floating screenshot's file promise lives under macOS TemporaryItems.
  // Names may be localized; the screenshot folder, not a basename, is evidence.
  if (locations.temporary === undefined || !inside(path, locations.temporary))
    return false;
  const parent = relative(realpathSync(locations.temporary), path);
  const folder = dirname(parent);
  return (
    dirname(folder) === "TemporaryItems" &&
    basename(folder).startsWith("NSIRD_screencaptureui_")
  );
}

/** Bytes captured at the input boundary, before a startup or decode can wait. */
export type CapturedPicturePaste = Readonly<{
  text: string;
  pictures?: readonly Picture[];
  refusal?: string;
}>;

/** Only call for terminal paste input, never for a typed or restored draft. */
export function capturePicturePaste(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
  locations: PictureLocations = hostPictureLocations(),
): CapturedPicturePaste {
  const paths = pastedPicturePaths(text, env.HOME ?? homedir());
  if (paths === undefined) return { text };
  try {
    if (paths.length > maximumPictures)
      throw new PictureRefusal(
        `One message can carry ${String(maximumPictures)} pictures.`,
      );
    const remote =
      env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined;
    return {
      text,
      pictures: paths.map((path) => readPicture(path, remote, locations)),
    };
  } catch (cause) {
    if (!(cause instanceof PictureRefusal)) throw cause;
    return { text, refusal: cause.message };
  }
}

function checked(name: string, bytes: Uint8Array, review = false): Picture {
  if (bytes.byteLength > maximumLocalImageInputBytes)
    throw new PictureRefusal(tooLarge);
  const header = localImageHeader(bytes);
  if (header === undefined) throw new PictureRefusal(unreadable);
  if (header.pixels > maximumLocalImagePixels)
    throw new PictureRefusal(
      `That picture is larger than ${String(maximumLocalImagePixels / 1_000_000)} million pixels.`,
    );
  return { name, bytes, review };
}

const systemError = z.object({ code: z.string() });

function fileCause(cause: Error, remote: boolean): string {
  const code = systemError.safeParse(cause).data?.code;
  if (code === "ENOENT")
    return remote ? "it is on another computer." : "there is no file there.";
  if (code === "EACCES" || code === "EPERM")
    return process.platform === "darwin"
      ? "permission denied. Allow your terminal in System Settings > Privacy & Security > Files and Folders."
      : "permission denied.";
  if (code === "ELOOP") return "symbolic links are not attached.";
  return code === undefined
    ? "the system refused."
    : `the system refused (${code}).`;
}

function readPicture(
  path: string,
  remote: boolean,
  locations: PictureLocations,
): Picture {
  let descriptor: number | undefined;
  try {
    // O_NONBLOCK prevents waiting for a FIFO writer; O_NOFOLLOW rejects a link
    // at the opened path. All checks and reads below use this one descriptor.
    descriptor = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stats = fstatSync(descriptor);
    if (!stats.isFile()) throw new PictureRefusal(unreadable);
    if (stats.size > maximumLocalImageInputBytes)
      throw new PictureRefusal(tooLarge);
    // Keep the full source for the send review, not only a truncated chip.
    const resolved = realpathSync(path);
    const current = lstatSync(resolved);
    // lstat still follows linked folders, so the resolved path must also
    // resolve to itself: a folder swapped for a link changes where it leads.
    if (
      current.dev !== stats.dev ||
      current.ino !== stats.ino ||
      realpathSync(resolved) !== resolved
    )
      throw new PictureRefusal("That file changed. Paste it again.");
    const review = !routinePicture(resolved, locations);
    const bytes = Buffer.alloc(
      Math.min(stats.size, maximumLocalImageInputBytes),
    );
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(
        descriptor,
        bytes,
        length,
        bytes.length - length,
        null,
      );
      if (read === 0) break;
      length += read;
    }
    return checked(resolved, bytes.subarray(0, length), review);
  } catch (cause) {
    if (cause instanceof PictureRefusal || !(cause instanceof Error))
      throw cause;
    throw new PictureRefusal(
      `Could not read that file: ${fileCause(cause, remote)}`,
      { cause },
    );
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** What reading the system clipboard can answer. */
type ClipboardPicture = Readonly<
  | { status: "read"; mimeType: string; bytes: Uint8Array }
  | { status: "empty" }
  | { status: "failed"; reason: string }
>;

/** Read the host clipboard once: a picture if it holds one, else its text. */
async function readHostClipboard(
  signal: AbortSignal,
): Promise<ClipboardPicture> {
  const clipboard = createHostClipboard({
    maxReadBytes: maximumLocalImageInputBytes,
    maxImagePixels: maximumLocalImagePixels,
  });
  try {
    const result = await clipboard.read({
      preferredTypes: [
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "text/plain",
      ],
      signal,
    });
    if (result.status === "read")
      return { status: "read", ...result.representation };
    // Only closing the chat cancels a read, and then nothing is said.
    if (result.status === "empty" || result.status === "cancelled")
      return { status: "empty" };
    const reasons = {
      unsupported: "Fungi cannot reach a clipboard on this computer.",
      "timed-out": "the clipboard did not answer in time.",
      "limit-exceeded": "what it holds is larger than 16 MB.",
      failed: "the system refused.",
    } as const;
    return { status: "failed", reason: reasons[result.status] };
  } finally {
    await clipboard.dispose();
  }
}

export type PictureDraft = Readonly<{
  /** The draft text as it is now. */
  text: () => string;
  images: () => readonly DraftImage[];
  setImages: (images: readonly DraftImage[]) => void;
  /** Put a paste into the editor, as the terminal would have. */
  insert: (text: string) => void;
  /** False only when the selected model is known not to take pictures. */
  seesImages: () => boolean;
  /** Say why, in one line. */
  refuse: (message: string) => void;
  /** Confirm unusual path sources; terminal paste does not identify a drop. */
  review: (sources: readonly string[]) => Promise<boolean>;
  /** Images taken back from an already admitted Session prompt, not storage. */
  recalled?: (image: DraftImage) => boolean;
}>;

const changed = "The draft changed. Review its pictures again before sending.";

/** Attach pasted pictures to one draft, one read at a time. */
export function createPictureAttachments(
  draft: PictureDraft,
  {
    env = process.env,
    readClipboard = readHostClipboard,
    locations = hostPictureLocations(),
  }: Readonly<{
    env?: NodeJS.ProcessEnv | undefined;
    locations?: PictureLocations | undefined;
    /** What the clipboard answers; the host's clipboard unless a test says. */
    readClipboard?:
      | ((
          signal: AbortSignal,
        ) => Promise<
          Readonly<
            | { status: "read"; mimeType: string; bytes: Uint8Array }
            | { status: "empty" }
            | { status: "failed"; reason: string }
          >
        >)
      | undefined;
  }> = {},
) {
  const lifetime = new AbortController();
  const remote = env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined;
  let pending = 0;
  let queue: Promise<void> = Promise.resolve();
  let reviewing = false;
  let queuedPictures = 0;

  const fail = (cause: unknown) => {
    if (lifetime.signal.aborted) return;
    draft.refuse(
      cause instanceof PictureRefusal
        ? cause.message
        : `Could not attach that picture: ${cause instanceof Error ? cause.message : "it could not be read."}`,
    );
  };
  /** Run after every earlier read; `recover` runs when this one fails. */
  const enqueue = (work: () => Promise<void>, recover?: () => void) => {
    pending += 1;
    queue = queue.then(async () => {
      try {
        lifetime.signal.throwIfAborted();
        await work();
      } catch (cause) {
        fail(cause);
        if (!lifetime.signal.aborted) recover?.();
      } finally {
        pending -= 1;
      }
    });
  };

  const room = (count: number) => promptImageCharacters(draft.text(), count);
  const shrink = async (
    name: string,
    bytes: Uint8Array,
    characters: number,
    review: boolean,
  ): Promise<DraftImage> => {
    const fitted = await fitLocalImage(
      "in this message",
      bytes,
      lifetime.signal,
      localPromptImageBound(Math.max(0, Math.floor(characters / 4) * 3)),
    );
    const image: DraftImage = {
      type: "image",
      mimeType: "image/jpeg",
      data: Buffer.from(fitted.bytes).toString("base64"),
    };
    names.set(image, name);
    if (review) needsReview.add(image);
    return image;
  };
  /**
   * Shrink what no longer fits its share; images of one message share it.
   * Answers only the replacements: pictures can leave or arrive meanwhile.
   */
  const refit = async (count: number) => {
    const characters = room(count);
    const smaller = new Map<DraftImage, DraftImage>();
    for (const [index, image] of draft.images().entries()) {
      if (image.data.length <= characters) continue;
      smaller.set(
        image,
        await shrink(
          names.get(image) ?? `Image ${String(index + 1)}`,
          Buffer.from(image.data, "base64"),
          characters,
          needsReview.has(image) ||
            (!names.has(image) && !draft.recalled?.(image)),
        ),
      );
    }
    return smaller;
  };
  /** The pictures attached now, never the list as it was before shrinking. */
  const attached = (smaller: ReadonlyMap<DraftImage, DraftImage>) =>
    draft.images().map((image) => smaller.get(image) ?? image);
  const add = async (pictures: readonly Picture[]) => {
    const count = draft.images().length + pictures.length;
    const smaller = await refit(count);
    const added: DraftImage[] = [];
    // One at a time: each decode takes its own memory.
    for (const picture of pictures)
      added.push(
        await shrink(picture.name, picture.bytes, room(count), picture.review),
      );
    lifetime.signal.throwIfAborted();
    draft.setImages([...attached(smaller), ...added]);
  };
  const admit = (count: number) => {
    if (!draft.seesImages()) throw new PictureRefusal(blind);
    if (draft.images().length + queuedPictures + count > maximumPictures)
      throw new PictureRefusal(
        `One message can carry ${String(maximumPictures)} pictures.`,
      );
  };

  /**
   * Take a paste that is picture paths. False leaves it to the editor, as text,
   * after saying why when it names a picture that cannot be attached.
   */
  const pasteCaptured = (captured: CapturedPicturePaste): boolean => {
    const { text, pictures } = captured;
    if (captured.refusal !== undefined) {
      fail(new PictureRefusal(captured.refusal));
      return false;
    }
    if (pictures === undefined) return false;
    try {
      admit(pictures.length);
    } catch (cause) {
      fail(cause);
      return false;
    }
    queuedPictures += pictures.length;
    enqueue(
      async () => {
        queuedPictures -= pictures.length;
        await add(pictures);
      },
      () => {
        draft.insert(text);
      },
    );
    return true;
  };
  const paste = (text: string): boolean =>
    pasteCaptured(capturePicturePaste(text, env, locations));

  return {
    paste,
    pasteCaptured,
    /** Ctrl+V: the clipboard's picture, or its text as an ordinary paste. */
    fromClipboard(): void {
      enqueue(async () => {
        if (remote)
          throw new PictureRefusal(
            "Could not read that picture: your clipboard is on another computer.",
          );
        const held = await readClipboard(lifetime.signal);
        lifetime.signal.throwIfAborted();
        if (held.status === "failed")
          throw new PictureRefusal(
            `Could not read the clipboard: ${held.reason}`,
          );
        const text =
          held.status === "read" && held.mimeType.startsWith("text/")
            ? new TextDecoder().decode(held.bytes)
            : undefined;
        if (held.status === "empty" || text === "")
          throw new PictureRefusal(
            "Nothing to paste: no picture or text on the clipboard.",
          );
        if (text !== undefined) {
          if (!paste(text)) draft.insert(text);
          return;
        }
        admit(1);
        await add([checked("Clipboard image", held.bytes)]);
      });
    },
    /**
     * An early Enter never reserves a future send. The attachment row must be
     * available before a fresh Enter can send the picture.
     */
    send(action: () => void, carriesImages: () => boolean): void {
      if (pending > 0) {
        draft.refuse(
          "Attaching picture. Press Enter again after its name appears.",
        );
        return;
      }
      const go = () => {
        if (!carriesImages() || draft.images().length === 0) {
          action();
          return;
        }
        if (!draft.seesImages()) {
          draft.refuse(blind);
          return;
        }
        const characters = room(draft.images().length);
        if (draft.images().every((image) => image.data.length <= characters)) {
          if (reviewing) return;
          const images = [...draft.images()];
          const sources = images.flatMap((image, index) =>
            needsReview.has(image) ||
            (!names.has(image) && !draft.recalled?.(image))
              ? [
                  names.get(image) ??
                    `Saved picture ${String(index + 1)} — source unknown`,
                ]
              : [],
          );
          if (sources.length === 0) {
            action();
            return;
          }
          reviewing = true;
          const text = draft.text();
          void draft
            .review(sources)
            .then((accepted) => {
              if (!accepted || lifetime.signal.aborted) return;
              if (
                draft.text() !== text ||
                images.length !== draft.images().length ||
                !images.every((image, index) => image === draft.images()[index])
              ) {
                draft.refuse(changed);
                return;
              }
              if (!draft.seesImages()) {
                draft.refuse(blind);
                return;
              }
              action();
            })
            .catch(fail)
            .finally(() => {
              reviewing = false;
            });
          return;
        }
        // Text written since the paste left the pictures less room.
        enqueue(async () => {
          const before = draft.images();
          const smaller = await refit(before.length);
          const now = draft.images();
          draft.setImages(attached(smaller));
          // A picture removed or added since Enter needs a fresh one.
          if (
            now.length !== before.length ||
            !before.every((image, index) => image === now[index])
          ) {
            draft.refuse(changed);
            return;
          }
          go();
        });
      };
      go();
    },
    /** Remove one picture; false when there is none there. */
    remove(index: number = draft.images().length - 1): boolean {
      const images = draft.images();
      if (index < 0 || index >= images.length) return false;
      draft.setImages(images.filter((_, at) => at !== index));
      return true;
    },
    /** The file's base name; a restored draft only knows its position. */
    name(image: DraftImage, index: number): string {
      const source = names.get(image);
      return source === undefined
        ? `Image ${String(index + 1)}`
        : basename(source);
    },
    close(): void {
      lifetime.abort();
    },
  };
}

export type PictureAttachments = ReturnType<typeof createPictureAttachments>;
