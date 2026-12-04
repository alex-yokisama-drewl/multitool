// Remembered last-used directory, keyed by picker media kind.
//
// Pure prefs logic, deliberately split from `./system.ts` so it is testable
// without mocking the dialog plugin. `system.ts` stays the one seam where
// `@tauri-apps/*` is touched; this file decides *which* directory it should
// open in.
//
// ## Why media kind, and not per-tool or one global directory
//
// Every picker in `system.ts` is extension-filtered, and that filter decides
// whether a remembered folder is any use. Reopening the video trimmer where
// you last picked PNGs shows a dialog with nothing in it — worse than no
// memory at all. So the key is what the picker *shows*.
//
// Per-tool memory would be wrong the other way: within a media kind the
// directory is nearly always the same. People crop, resize and compress the
// same photos out of the same folder, and per-tool memory would make them
// navigate there three times for one batch of work.
//
// Note this is **not** `ToolCategory` from the registry. Images → PDF is
// category `pdf` but picks images, so category would send it to the wrong
// folder.
//
// ## Why `pdf` and `image` share one slot
//
// They are the two halves of one round trip: split a PDF into pages, edit the
// pages, combine them back. Kept apart, the Images → PDF picker ignores the
// PDF you just split — its own memory is whatever images you touched last,
// which may be a week old and somewhere else entirely. Sharing lands the
// picker on the PDF's folder, one click from the pages beside it.
//
// The cost is the extension-filter problem above, in miniature: opening a PDF
// mid-photo-session moves the image picker to the PDF's folder. That is one
// navigation, against a round trip that otherwise misses every time, and the
// slot follows whichever of the two was touched last — so a run of
// image-only work keeps pointing at images.
//
// Audio and video stay separate: nothing round-trips between them and the
// document pair.

import { definePrefs, nonEmptyString } from "./prefs";
import { parentDir } from "./utils";

/** What a picker's extension filter shows. */
export type PickerKind = "pdf" | "image" | "audio" | "video";

/** Storage slot a kind reads and writes. `pdf` and `image` share one. */
type DirectorySlot = "document" | "audio" | "video";

function slotFor(kind: PickerKind): DirectorySlot {
  return kind === "pdf" || kind === "image" ? "document" : kind;
}

/**
 * Per-slot directories plus `any`, the most recent directory picked in any
 * slot. `any` is the fallback for a slot used for the first time: when it
 * guesses wrong the user is no worse off than with no memory at all, and
 * when every asset for a job sits in one project folder it is exactly right.
 *
 * Empty string means "nothing remembered" — `nonEmptyString` rejects it on
 * read, so a blank never reaches the dialog.
 *
 * The old per-kind `pdf` / `image` entries are simply absent from this
 * shape; the per-field sanitizers drop them and `document` starts empty.
 * That is a one-time loss of two remembered paths, which `any` covers on
 * the next pick — not a reason to bump `SETTINGS_VERSION`, which would
 * discard every unrelated preference alongside them.
 */
const directories = definePrefs(
  "app:last-directory",
  { document: "", audio: "", video: "", any: "" },
  {
    document: nonEmptyString(),
    audio: nonEmptyString(),
    video: nonEmptyString(),
    any: nonEmptyString(),
  },
);

/**
 * Record the directory of a just-picked file against its kind.
 *
 * Takes the file path rather than a directory so callers can hand over the
 * picker's result directly. A path with no parent directory is ignored.
 */
export function rememberDirectory(kind: PickerKind, filePath: string): void {
  const dir = parentDir(filePath);
  if (dir === "") return;
  directories.write(slotFor(kind), dir);
  directories.write("any", dir);
}

/**
 * Directories to try for `kind`, best first: the kind's own slot, then the
 * global fallback. Deduplicated, and empties dropped.
 *
 * Returning candidates rather than one answer keeps the existence check —
 * which needs IPC — on the `system.ts` side of the seam.
 */
export function directoryCandidates(kind: PickerKind): string[] {
  const current = directories.read();
  return [...new Set([current[slotFor(kind)], current.any])].filter(
    (dir) => dir.length > 0,
  );
}

/**
 * `dir`'s ancestors, nearest first, stopping before the filesystem root.
 *
 * Used when every remembered directory has vanished — a deleted export
 * folder, an unplugged drive. Handing the dialog nothing falls back to the
 * OS default, which on GTK is the "Recent files" view rather than any
 * folder; the nearest surviving ancestor is a better guess and is usually
 * one level up.
 *
 * Root itself is excluded deliberately: opening a dialog at `/` is no more
 * useful than the OS default, and on Windows a bare `C:` is drive-relative
 * rather than a directory.
 */
export function ancestorsOf(dir: string): string[] {
  const out: string[] = [];
  let current = parentDir(dir);
  while (current !== "" && !isFilesystemRoot(current)) {
    out.push(current);
    current = parentDir(current);
  }
  return out;
}

function isFilesystemRoot(path: string): boolean {
  return path === "/" || path === "\\" || /^[A-Za-z]:$/.test(path);
}
