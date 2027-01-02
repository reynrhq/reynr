import { pathInMessage } from "./drop";
import { isWindows, readPicture } from "./tauri";

/** A picture that was pasted or dropped into the message box and is not sent yet. */
export interface Picture {
  /** The file the CLI reads: a temporary one, or the one that was dropped. */
  path: string;
  /** For the small preview. */
  url: string;
}

/** Of each task, kept while the terminal or another task is shown. */
const unsent = new Map<string, Picture[]>();
export const picturesOf = (sessionId: string): Picture[] => unsent.get(sessionId) ?? [];
export function keepPictures(sessionId: string, pictures: Picture[]): void {
  if (pictures.length > 0) unsent.set(sessionId, pictures);
  else unsent.delete(sessionId);
}

/** The message as it is sent. The CLIs get a pasted picture as they get one that is dragged in: by its path. */
export function withPictures(text: string, pictures: Picture[], windows = isWindows()): string {
  const paths = pictures.map((p) => pathInMessage(p.path, windows)).filter((p) => p !== null);
  return paths.length === 0 ? text : [text.trimEnd(), ...paths].filter(Boolean).join(" ");
}

/**
 * Whole paths of pictures, in quotes when they have spaces. Not an address, not a path inside
 * the project, and not one of another computer, which looking at it would connect to. */
const PICTURES = /(?<![^\s])(?:"((?:\/(?![\\/])|[A-Za-z]:\\)[^"\n]*?\.(?:png|jpe?g|gif|webp))"|((?:\/(?![\\/])|[A-Za-z]:\\)[^\s"]*?\.(?:png|jpe?g|gif|webp)))(?!\S)/gi;
/** A sent message in parts: its words, and the pictures, whose long path nobody has written. */
export function partsOfMessage(text: string): { text: string; picture: boolean }[] {
  const parts: { text: string; picture: boolean }[] = [];
  let from = 0;
  for (const found of text.matchAll(PICTURES)) {
    if (found.index > from) parts.push({ text: text.slice(from, found.index), picture: false });
    parts.push({ text: found[1] ?? found[2], picture: true });
    from = found.index + found[0].length;
  }
  if (from < text.length || parts.length === 0) parts.push({ text: text.slice(from), picture: false });
  return parts;
}

/** The pictures at the end of a message, which are shown below its words. */
export function endPictures(text: string): { words: ReturnType<typeof partsOfMessage>; pictures: string[] } {
  const words = partsOfMessage(text);
  const pictures: string[] = [];
  while (words.length > 0) {
    const last = words[words.length - 1];
    if (last.picture) pictures.unshift(last.text);
    else if (last.text.trim() !== "") break;
    words.pop();
  }
  if (pictures.length > 0 && words.length > 0) words[words.length - 1].text = words[words.length - 1].text.trimEnd();
  return { words, pictures };
}

/** Twice as large as they are shown, for sharp screens. The whole files would take a lot of memory. */
const SMALL = { width: 208, height: 136 };
async function shrink(url: string): Promise<string> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const scale = Math.max(SMALL.width / image.naturalWidth, SMALL.height / image.naturalHeight);
  if (!(scale < 1)) return url;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}
const small = new Map<string, Promise<string | null>>();
let before: Promise<unknown> = Promise.resolve();
/** A small copy of a picture that was sent. Null when the file is gone. One after another, as they may be large. */
export function smallPicture(path: string): Promise<string | null> {
  let found = small.get(path);
  if (!found) {
    found = before.then(() => readPicture(path)).then(shrink).catch(() => null);
    before = found;
    small.set(path, found);
  }
  return found;
}

const ZOOMS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
/** The next larger or smaller size, from any size a picture has when it fits the window. */
export function stepZoom(scale: number, step: 1 | -1): number {
  const next = step > 0 ? ZOOMS.find((z) => z > scale * 1.01) : ZOOMS.filter((z) => z < scale * 0.99).pop();
  return next ?? scale;
}

export const pastedPictures = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].filter((f) => /^image\/(?:png|jpeg|gif|webp)$/.test(f.type));

export const asDataUrl = (file: Blob): Promise<string> =>
  new Promise((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(file);
  });
