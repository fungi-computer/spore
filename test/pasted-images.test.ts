import { afterAll, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { promptImageCharacters } from "@fungi.computer/session-wire";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setImmediate } from "node:timers/promises";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import {
  capturePicturePaste,
  createPictureAttachments,
  persistDraftPicture,
  type DraftImage,
} from "../src/button/pasted-images.js";

const root = mkdtempSync(join(tmpdir(), "fungi-pictures-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const canvas = () =>
  sharp({
    create: {
      width: 2_000,
      height: 1_000,
      channels: 3,
      background: "#3366aa",
    },
  });
const png = await canvas().png().toBuffer();
function file(name: string, bytes: Uint8Array | string = png) {
  const path = join(root, name);
  writeFileSync(path, bytes);
  return path;
}
/** A path as macOS terminals type a drop: a backslash before each special. */
const escaped = (path: string) =>
  path.replace(/[ ()$#'&\u202f]/gu, (mark) => `\\${mark}`);

type Options = Parameters<typeof createPictureAttachments>[1];
function harness(
  options: Options = { env: {} },
  seesImages = true,
  review: (sources: readonly string[]) => Promise<boolean> = () =>
    Promise.resolve(true),
  initialImages: readonly DraftImage[] = [],
  recalled: (image: DraftImage) => boolean = () => false,
) {
  let images: readonly DraftImage[] = initialImages;
  let text = "";
  const inserted: string[] = [];
  const refused: string[] = [];
  const state = { seesImages };
  const completed = Promise.withResolvers<undefined>();
  const pictures = createPictureAttachments(
    {
      text: () => text,
      images: () => images,
      setImages: (next) => {
        images = next;
        completed.resolve(undefined);
      },
      insert: (value) => {
        inserted.push(value);
        completed.resolve(undefined);
      },
      seesImages: () => state.seesImages,
      refuse: (message) => {
        refused.push(message);
        if (!message.startsWith("Attaching picture."))
          completed.resolve(undefined);
      },
      review,
      recalled,
    },
    options,
  );
  /** Wait for an attachment/refusal/text outcome, never use a send as a barrier. */
  const settled = async () => {
    await completed.promise;
    await setImmediate();
  };
  return {
    pictures,
    inserted,
    refused,
    state,
    settled,
    images: () => images,
    write: (value: string) => {
      text = value;
    },
  };
}

const shot = file("Screenshot 2026-12-28 at 1.02.03\u202fPM.png");
const odd = file("a $HOME #2 (final) it's.png");
const plain = file("plain.png");
const second = file("second shot.png");
const bracketed = file("Screenshot (2).png");

const locations = {
  home: join(root, "home"),
  temporary: join(root, "temporary"),
};
for (const folder of ["Desktop", "Downloads", "Pictures"])
  mkdirSync(join(locations.home, folder), { recursive: true });
const screenshotFolder = join(
  locations.temporary,
  "TemporaryItems",
  "NSIRD_screencaptureui_fixture",
);
mkdirSync(screenshotFolder, { recursive: true });

for (const folder of ["Desktop", "Downloads", "Pictures"])
  test(`a picture from ${folder} needs only its attachment row`, async () => {
    const path = join(locations.home, folder, "normal picture.png");
    writeFileSync(path, png);
    const reviews: (readonly string[])[] = [];
    const draft = harness({ env: {}, locations }, true, (sources) => {
      reviews.push(sources);
      return Promise.resolve(false);
    });
    expect(draft.pictures.paste(escaped(path))).toBe(true);
    await draft.settled();
    let sent = 0;
    draft.pictures.send(
      () => {
        sent += 1;
      },
      () => true,
    );
    expect(sent).toBe(1);
    expect(reviews).toEqual([]);
    const image = draft.images()[0];
    if (image === undefined) throw new Error("Nothing was attached");
    expect(draft.pictures.name(image, 0)).toBe("normal picture.png");
  });

for (const name of ["Screenshot 1.02\u202fPM.png", "Captura de pantalla.png"])
  test(`a temporary macOS screenshot ${name} is captured once and needs no question`, async () => {
    const path = join(screenshotFolder, name);
    writeFileSync(path, png);
    const captured = capturePicturePaste(escaped(path), {}, locations);
    rmSync(path);
    const draft = harness({ env: {}, locations }, true, () =>
      Promise.resolve(false),
    );
    expect(draft.pictures.pasteCaptured(captured)).toBe(true);
    await draft.settled();
    let sent = 0;
    draft.pictures.send(
      () => {
        sent += 1;
      },
      () => true,
    );
    expect(sent).toBe(1);
  });

test("a screenshot-like private path still needs review and a Desktop symlink is rejected", async () => {
  const privatePath = file("Screenshot private.png");
  const link = join(locations.home, "Desktop", "innocent.png");
  symlinkSync(privatePath, link);
  expect(capturePicturePaste(link, {}, locations).refusal).toBeDefined();
  for (const path of [privatePath, shot]) {
    const reviews: (readonly string[])[] = [];
    const draft = harness({ env: {}, locations }, true, (sources) => {
      reviews.push(sources);
      return Promise.resolve(false);
    });
    expect(draft.pictures.paste(escaped(path))).toBe(true);
    await draft.settled();
    let sent = 0;
    draft.pictures.send(
      () => {
        sent += 1;
      },
      () => true,
    );
    await Promise.resolve();
    expect(reviews).toHaveLength(1);
    expect(sent).toBe(0);
  }
});

test("direct clipboard image bytes need no source question", async () => {
  const draft = harness(
    {
      env: {},
      readClipboard: () =>
        Promise.resolve({
          status: "read",
          mimeType: "image/png",
          bytes: png,
        }),
    },
    true,
    () => Promise.resolve(false),
  );
  draft.pictures.fromClipboard();
  await draft.settled();
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  expect(sent).toBe(1);
});

test("recalled image bytes are not a new unusual path paste", () => {
  const image: DraftImage = {
    type: "image",
    mimeType: "image/png",
    data: png.toString("base64"),
  };
  const draft = harness(
    { env: {} },
    true,
    () => Promise.resolve(false),
    [image],
    () => true,
  );
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  expect(sent).toBe(1);
});

test("a saved image without source evidence always needs approval", async () => {
  const image: DraftImage = {
    type: "image",
    mimeType: "image/png",
    data: png.toString("base64"),
  };
  const reviews: (readonly string[])[] = [];
  const draft = harness(
    { env: {} },
    true,
    (sources) => {
      reviews.push(sources);
      return Promise.resolve(false);
    },
    [image],
  );
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  await Promise.resolve();
  expect(sent).toBe(0);
  expect(reviews).toEqual([["Saved picture 1 — source unknown"]]);
  expect(persistDraftPicture(image)).toBe(false);
});

test("recall approval belongs to the recalled image, not other unknown pictures", async () => {
  const admitted: DraftImage = {
    type: "image",
    mimeType: "image/png",
    data: png.toString("base64"),
  };
  const unknown = { ...admitted };
  const reviews: (readonly string[])[] = [];
  const draft = harness(
    { env: {} },
    true,
    (sources) => {
      reviews.push(sources);
      return Promise.resolve(false);
    },
    [admitted, unknown],
    (image) => image === admitted,
  );
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  await Promise.resolve();
  expect(reviews).toEqual([["Saved picture 2 — source unknown"]]);
  expect(sent).toBe(0);
});

test("Enter during a clipboard read never sends when that read finishes", async () => {
  const held = Promise.withResolvers<{
    status: "read";
    mimeType: string;
    bytes: Uint8Array;
  }>();
  const draft = harness({ env: {}, readClipboard: () => held.promise });
  draft.pictures.fromClipboard();
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  held.resolve({ status: "read", mimeType: "image/png", bytes: png });
  await draft.settled();
  expect(draft.images()).toHaveLength(1);
  expect(sent).toBe(0);
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  expect(sent).toBe(1);
});

test("Enter while a routine-folder path is being fitted requires a fresh Enter", async () => {
  const path = join(locations.home, "Pictures", "early.png");
  writeFileSync(path, png);
  const draft = harness({ env: {}, locations });
  draft.pictures.paste(path);
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  await draft.settled();
  expect(draft.images()).toHaveLength(1);
  expect(sent).toBe(0);
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  expect(sent).toBe(1);
});

test("an unapproved path image is excluded from draft storage", async () => {
  const draft = harness();
  draft.pictures.paste(plain);
  await draft.settled();
  expect(draft.images().every(persistDraftPicture)).toBe(false);
});

test("a named pipe posing as a PNG is refused without waiting for a writer", () => {
  const path = join(root, "pipe.png");
  const result = spawnSync("mkfifo", [path]);
  expect(result.status).toBe(0);
  expect(capturePicturePaste(path, {}).refusal).toBeDefined();
});

for (const [form, pasted, count] of [
  ["a bare path", plain, 1],
  ["a trailing space", `${plain} `, 1],
  ["a trailing newline", `${plain}\n`, 1],
  ["a macOS escaped drop", `${escaped(shot)} `, 1],
  ["a raw narrow space", shot, 1],
  [
    "a raw narrow space among escapes",
    escaped(shot).replace("\\\u202f", "\u202f"),
    1,
  ],
  ["single quotes", `'${shot}'`, 1],
  ["double quotes", `"${shot}"`, 1],
  ["a file URL", pathToFileURL(shot).href, 1],
  ["shell characters, escaped", escaped(odd), 1],
  ["shell characters, unescaped", odd, 1],
  ["two files", `${escaped(shot)} ${escaped(second)} `, 2],
  ["two unescaped paths, one a line", `${shot}\n${second}\n`, 2],
  ["spaces alone escaped", bracketed.replaceAll(" ", "\\ "), 1],
  [
    "two files with spaces alone escaped",
    `${bracketed.replaceAll(" ", "\\ ")} ${second.replaceAll(" ", "\\ ")}`,
    2,
  ],
] as const)
  test(`a paste of ${form} attaches`, async () => {
    const draft = harness();
    expect(draft.pictures.paste(pasted)).toBe(true);
    await draft.settled();
    expect(draft.refused).toEqual([]);
    expect(draft.images()).toHaveLength(count);
    const [image] = draft.images();
    if (image === undefined) throw new Error("Nothing was attached");
    const sent = await sharp(Buffer.from(image.data, "base64")).metadata();
    expect([sent.format, sent.width, sent.height]).toEqual([
      "jpeg",
      1_568,
      784,
    ]);
  });

test("~/ paths, JPEG, GIF and WebP attach, and a chip carries the base name", async () => {
  for (const [name, encode] of [
    ["photo.jpg", () => canvas().jpeg()],
    ["move.gif", () => canvas().gif()],
    ["drawing.webp", () => canvas().webp()],
  ] as const) {
    file(name, await encode().toBuffer());
    const draft = harness({ env: { HOME: root } });
    expect(draft.pictures.paste(`~/${name}`)).toBe(true);
    await draft.settled();
    const [image] = draft.images();
    if (image === undefined) throw new Error("Nothing was attached");
    expect(draft.pictures.name(image, 0)).toBe(name);
  }
});

for (const [what, pasted] of [
  ["prose with a path", `look at ${plain}`],
  ["a path followed by prose", `${plain} is broken`],
  ["a path that is not a picture", file("notes.txt", "hello")],
  ["a relative path", "plain.png"],
  ["a picture among other files", `${plain} ${file("other.log", "x")}`],
  ["a command", "/help"],
  ["ordinary text", "What does this say?"],
  ["code with a template literal", 'const a = `${ok ? "yes" : "no"}`;'],
] as const)
  test(`${what} stays text and reads nothing`, () => {
    const draft = harness();
    expect(draft.pictures.paste(pasted)).toBe(false);
    expect(draft.refused).toEqual([]);
    expect(draft.images()).toHaveLength(0);
  });

const huge = file("huge.png", Buffer.concat([png, Buffer.alloc(16_777_216)]));
for (const [what, path, env, message] of [
  ["over 16 MB", huge, {}, "That picture is larger than 16 MB."],
  [
    "not really a picture",
    file("notes.png", "just words"),
    {},
    "That file is not a picture Fungi can read (PNG, JPEG, GIF or WebP).",
  ],
  [
    "a HEIC photo",
    file("photo.heic", Buffer.from("\0\0\0\u0018ftypheic\0\0\0\0")),
    {},
    "That file is not a picture Fungi can read (PNG, JPEG, GIF or WebP).",
  ],
  [
    "missing",
    join(root, "gone.png"),
    {},
    "Could not read that file: there is no file there.",
  ],
  [
    "on the other side of SSH",
    join(root, "laptop.png"),
    { SSH_CONNECTION: "203.0.113.10 1 203.0.113.11 22" },
    "Could not read that file: it is on another computer.",
  ],
] as const)
  test(`a picture that is ${what} is refused by name and stays text`, () => {
    const draft = harness({ env });
    expect(draft.pictures.paste(path)).toBe(false);
    expect(draft.refused).toEqual([message]);
    expect(draft.images()).toHaveLength(0);
  });

test("a picture that cannot be decoded gives its paste back and sends nothing", async () => {
  const draft = harness();
  const cut = file("cut.png", png.subarray(0, 64));
  let sent = 0;
  expect(draft.pictures.paste(cut)).toBe(true);
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  await draft.settled();
  expect(sent).toBe(0);
  expect(draft.inserted).toEqual([cut]);
  expect(draft.refused.at(-1)).toStartWith("Could not attach that picture: ");
  expect(draft.images()).toHaveLength(0);
});

test("a model that cannot look at pictures refuses them, on paste and on send", async () => {
  const blind = "This model cannot look at pictures. Pick one that can.";
  const refusedPaste = harness({ env: {} }, false);
  expect(refusedPaste.pictures.paste(plain)).toBe(false);
  expect(refusedPaste.refused).toEqual([blind]);

  const switched = harness();
  expect(switched.pictures.paste(plain)).toBe(true);
  await switched.settled();
  switched.state.seesImages = false;
  let sent = 0;
  switched.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  expect(sent).toBe(0);
  expect(switched.refused).toEqual([blind]);
});

test("removing takes out one picture, the last unless one is named", async () => {
  const draft = harness();
  draft.pictures.paste(`${escaped(shot)} ${escaped(second)}`);
  await draft.settled();
  const [first] = draft.images();
  expect(draft.pictures.remove()).toBe(true);
  expect(draft.images()).toEqual(first === undefined ? [] : [first]);
  expect(draft.pictures.remove(0)).toBe(true);
  expect(draft.pictures.remove()).toBe(false);
});

test("a screenshot's bytes survive deletion immediately after the paste arrives", async () => {
  const path = file("temporary screenshot.png");
  const captured = capturePicturePaste(path, {});
  rmSync(path);
  const draft = harness();
  expect(draft.pictures.pasteCaptured(captured)).toBe(true);
  await draft.settled();
  expect(draft.images()).toHaveLength(1);
  expect(draft.refused).toEqual([]);
});

test("hostile path text cannot send a private image until its full source is approved", async () => {
  const decision = Promise.withResolvers<boolean>();
  const reviewed: (readonly string[])[] = [];
  const draft = harness({ env: {} }, true, (sources) => {
    reviewed.push(sources);
    return decision.promise;
  });
  draft.pictures.paste(plain);
  await draft.settled();
  let sent = 0;
  const send = () => {
    sent += 1;
  };
  draft.pictures.send(send, () => true);
  draft.pictures.send(send, () => true);
  expect(reviewed).toEqual([[plain]]);
  expect(sent).toBe(0);
  decision.resolve(false);
  await decision.promise;
  expect(sent).toBe(0);
});

test("explicit approval sends exactly the reviewed draft, not a later edit", async () => {
  const decision = Promise.withResolvers<boolean>();
  const draft = harness({ env: {} }, true, () => decision.promise);
  draft.pictures.paste(plain);
  await draft.settled();
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  draft.write("changed while reviewing");
  decision.resolve(true);
  await decision.promise;
  expect(sent).toBe(0);
  expect(draft.refused).toEqual([
    "The draft changed. Review its pictures again before sending.",
  ]);
});

test("approval is necessary and sufficient for an unchanged image draft", async () => {
  const decision = Promise.withResolvers<boolean>();
  const draft = harness({ env: {} }, true, () => decision.promise);
  draft.pictures.paste(plain);
  await draft.settled();
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  expect(sent).toBe(0);
  decision.resolve(true);
  await decision.promise;
  expect(sent).toBe(1);
});

test("Ctrl+V attaches a clipboard picture, pastes its text, and names failures", async () => {
  const held = (
    answer: Awaited<ReturnType<NonNullable<Options>["readClipboard"] & object>>,
  ) => harness({ env: {}, readClipboard: () => Promise.resolve(answer) });
  const picture = held({ status: "read", mimeType: "image/png", bytes: png });
  picture.pictures.fromClipboard();
  await picture.settled();
  expect(picture.images()).toHaveLength(1);

  const text = held({
    status: "read",
    mimeType: "text/plain",
    bytes: Buffer.from("just words"),
  });
  text.pictures.fromClipboard();
  await text.settled();
  expect(text.inserted).toEqual(["just words"]);

  const broken = held({
    status: "failed",
    reason: "Fungi cannot reach a clipboard on this computer.",
  });
  broken.pictures.fromClipboard();
  await broken.settled();
  expect(broken.refused).toEqual([
    "Could not read the clipboard: Fungi cannot reach a clipboard on this computer.",
  ]);

  const code = 'const a = `${ok ? "yes" : "no"}`;';
  const pastedCode = held({
    status: "read",
    mimeType: "text/plain",
    bytes: Buffer.from(code),
  });
  pastedCode.pictures.fromClipboard();
  await pastedCode.settled();
  expect(pastedCode.inserted).toEqual([code]);
  expect(pastedCode.refused).toEqual([]);

  const nothing = held({ status: "empty" });
  nothing.pictures.fromClipboard();
  await nothing.settled();
  expect(nothing.refused).toEqual([
    "Nothing to paste: no picture or text on the clipboard.",
  ]);

  let reads = 0;
  const remote = harness({
    env: { SSH_TTY: "/dev/pts/1" },
    readClipboard: () => {
      reads += 1;
      return Promise.resolve({ status: "empty" });
    },
  });
  remote.pictures.fromClipboard();
  await remote.settled();
  expect(reads).toBe(0);
  expect(remote.refused).toEqual([
    "Could not read that picture: your clipboard is on another computer.",
  ]);
});

test("only a file directly inside one screenshot folder skips the question", () => {
  const loose = join(
    locations.temporary,
    "TemporaryItems",
    "NSIRD_screencaptureui_loose.png",
  );
  const deep = join(screenshotFolder, "nested", "deep.png");
  mkdirSync(join(screenshotFolder, "nested"), { recursive: true });
  for (const path of [loose, deep]) {
    writeFileSync(path, png);
    const captured = capturePicturePaste(path, {}, locations);
    expect(captured.pictures?.[0]?.review).toBe(true);
  }
});

test("a picture removed while the others are shrunk stays removed and nothing is sent", async () => {
  const draft = harness();
  const second = file("second-removed.png");
  draft.pictures.paste(`${escaped(plain)} ${escaped(second)}`);
  await draft.settled();
  const [first, removed] = draft.images();
  if (first === undefined || removed === undefined)
    throw new Error("Nothing was attached");
  // Text written since the paste leaves each picture less room than it takes.
  draft.write(
    "x".repeat(promptImageCharacters("", 2) * 2 - removed.data.length),
  );
  let sent = 0;
  draft.pictures.send(
    () => {
      sent += 1;
    },
    () => true,
  );
  await setImmediate();
  expect(draft.pictures.remove(1)).toBe(true);
  while (draft.refused.length === 0 && sent === 0) await setImmediate();
  expect(sent).toBe(0);
  expect(draft.images()).toHaveLength(1);
  expect(draft.refused).toEqual([
    "The draft changed. Review its pictures again before sending.",
  ]);
});

test("a folder swapped between open and check cannot skip the question", () => {
  const secret = join(root, "private-folder");
  const trusted = join(locations.home, "Desktop", "swapped");
  const harmless = join(root, "harmless-folder");
  for (const folder of [secret, harmless]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "p.png"), png);
  }
  const link = () => {
    symlinkSync(secret, trusted);
  };
  link();
  const path = join(trusted, "p.png");
  const realpath = fs.realpathSync;
  let swapped = false;
  // SAFETY: the code under test passes one string path and reads a string back.
  const spy = spyOn(fs, "realpathSync").mockImplementation(((
    target: string,
  ) => {
    if (target !== path || swapped) return realpath(target);
    swapped = true;
    // A real folder while the path is resolved, a link again right after.
    fs.unlinkSync(trusted);
    fs.renameSync(harmless, trusted);
    const resolved = realpath(target);
    fs.renameSync(trusted, harmless);
    link();
    return resolved;
  }) as typeof fs.realpathSync);
  try {
    const captured = capturePicturePaste(path, {}, locations);
    expect(swapped).toBe(true);
    expect(captured.pictures).toBeUndefined();
    expect(captured.refusal).toBe("That file changed. Paste it again.");
  } finally {
    spy.mockRestore();
  }
});

test("a pasted picture is opened once", () => {
  const spy = spyOn(fs, "openSync");
  try {
    expect(capturePicturePaste(plain, {}).pictures).toHaveLength(1);
    expect(spy.mock.calls.filter(([target]) => target === plain)).toHaveLength(
      1,
    );
  } finally {
    spy.mockRestore();
  }
});

test("the screenshot folder is trusted on macOS only", () => {
  const temporary = join(root, "system-temporary");
  const folder = join(
    temporary,
    "TemporaryItems",
    "NSIRD_screencaptureui_host",
  );
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "host.png");
  writeFileSync(path, png);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  try {
    const captured = capturePicturePaste(path, {});
    expect(captured.pictures?.[0]?.review).toBe(process.platform !== "darwin");
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
});
