// Thin wrappers around Tauri plugin-dialog / plugin-opener.
//
// Components stay presentational and Playwright mocks the OS-touching calls
// at this seam — same pattern as the per-tool IPC wrappers in `./tools/`.

import {
  convertFileSrc as rawConvertFileSrc,
  invoke,
} from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  CONVERTIBLE_AUDIO,
  CONVERTIBLE_IMAGES,
  IMAGE_FILES,
  PDF_FILE,
  RASTER_IMAGE,
  VIDEO_FILE,
  VIDEO_FILES,
  AUDIO_FILE,
  type FileSource,
} from "./fileSources";
import {
  ancestorsOf,
  directoryCandidates,
  rememberDirectory,
  type PickerKind,
} from "./lastDirectory";

// Wrap convertFileSrc so all `@tauri-apps/api` access happens at the
// system.ts seam — same pattern as the picker / opener wrappers. The
// Playwright mock under `tests/e2e/mocks/system.ts` returns a placeholder
// URL since Tauri's `__TAURI_INTERNALS__` global isn't available in a
// regular Chromium.
export function imageAssetUrl(path: string): string {
  return rawConvertFileSrc(path);
}

// Same wrapper, audio-shaped name — the trimmer feeds the URL into
// `fetch()` + `AudioContext.decodeAudioData`, not `<img>`. One impl;
// two clearly-named call sites so the picker→preview pipeline reads
// idiomatically on both tools.
export function audioAssetUrl(path: string): string {
  return rawConvertFileSrc(path);
}

// --- picker plumbing -------------------------------------------------------
//
// Every picker below opens in the directory the user last picked that kind
// of file from, and records where they landed. Both halves live here rather
// than in the tool components, so a new tool inherits the behaviour by
// calling an existing picker and the registry contract stays intact
// (ARCHITECTURE §3.1). The key is the picker's media kind — see
// `./lastDirectory.ts` for why it isn't per-tool or one global directory.

/**
 * Where the dialog for `kind` should open, or `undefined` to let the OS
 * choose.
 *
 * The existence check matters: removable drives get unplugged and folders
 * get deleted between sessions, and a dialog pointed at a vanished path
 * behaves differently on every platform.
 *
 * Every remembered directory is tried as-is before any of them is climbed,
 * so a surviving second choice beats an ancestor of the first. Only once
 * they have all vanished does the best candidate's nearest surviving
 * ancestor stand in — see `ancestorsOf` for why that beats `undefined`.
 */
async function defaultPathFor(kind: PickerKind): Promise<string | undefined> {
  const candidates = directoryCandidates(kind);
  for (const dir of candidates) {
    if (await invoke<boolean>("directory_exists", { path: dir })) return dir;
  }
  const best = candidates[0];
  if (best === undefined) return undefined;
  for (const dir of ancestorsOf(best)) {
    if (await invoke<boolean>("directory_exists", { path: dir })) return dir;
  }
  return undefined;
}

async function openDialog(source: FileSource): Promise<string[] | null> {
  const result = await open({
    multiple: source.multiple,
    directory: false,
    filters: [{ name: source.label, extensions: await source.extensions() }],
    defaultPath: await defaultPathFor(source.kind),
  });
  if (result === null) return null;
  return Array.isArray(result) ? result : [result];
}

async function pickOne(source: FileSource): Promise<string | null> {
  const paths = await openDialog(source);
  const path = paths?.[0] ?? null;
  if (path !== null) rememberDirectory(source.kind, path);
  return path;
}

/**
 * Tauri's plugin-dialog returns `null` on cancel and an array of
 * one-or-more paths on confirm — never an empty array. Callers depend on
 * that null-vs-array contract, so it is preserved here.
 */
async function pickMany(source: FileSource): Promise<string[] | null> {
  const paths = await openDialog(source);
  if (paths === null) return null;
  // Remember the first path's directory: a multi-select dialog can only
  // span one folder, so any element answers the same question.
  if (paths[0] !== undefined) rememberDirectory(source.kind, paths[0]);
  return paths;
}

export async function pickPdfFile(): Promise<string | null> {
  return await pickOne(PDF_FILE);
}

// Returns the picked paths in the order the OS dialog produced them (the
// tool sorts them ascending before staging).
export async function pickImageFiles(): Promise<string[] | null> {
  return await pickMany(IMAGE_FILES);
}

export async function pickConvertibleImages(): Promise<string[] | null> {
  return await pickMany(CONVERTIBLE_IMAGES);
}

export async function pickRasterImage(): Promise<string | null> {
  return await pickOne(RASTER_IMAGE);
}

export async function pickConvertibleAudio(): Promise<string[] | null> {
  return await pickMany(CONVERTIBLE_AUDIO);
}

export async function pickAudioFile(): Promise<string | null> {
  return await pickOne(AUDIO_FILE);
}

export async function pickVideoFile(): Promise<string | null> {
  return await pickOne(VIDEO_FILE);
}

export async function pickVideoFiles(): Promise<string[] | null> {
  return await pickMany(VIDEO_FILES);
}

export async function revealInFolder(path: string): Promise<void> {
  await revealItemInDir(path);
}

// Stat a file via the backend (avoids pulling in `tauri-plugin-fs` for a
// single size lookup). Used by the Image Compress staging UI to show
// source sizes before the run starts. Throws the `AppErrorEnvelope`
// shape on missing / permission-denied paths.
export async function fileSize(path: string): Promise<number> {
  return await invoke<number>("file_size", { path });
}

// Grant the webview asset-protocol access to a set of picked media paths
// (images or audio), so `convertFileSrc(path)` can render thumbnails or
// stream into `<audio>` / `AudioContext.decodeAudioData`. Tauri's asset-
// protocol scope starts empty by default (see DECISIONS.md → "Asset
// protocol scope: dynamic per-pick"); this is the per-pick widening. The
// Rust side re-validates the extension against `IMAGE_EXTS + AUDIO_EXTS`
// so a direct IPC call can't widen the grant past supported media.
export async function allowMediaPreview(paths: string[]): Promise<void> {
  await invoke("allow_media_preview", { paths });
}
