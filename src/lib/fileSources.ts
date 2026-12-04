// What each tool's file input accepts, as data.
//
// Deliberately **not** in `./system.ts`: that module is swapped for a mock
// under Playwright (see `e2eAliases` in vite.config.ts), and anything a tool
// imports from it has to be re-declared in the mock. These are pure data with
// no OS access, so putting them here keeps one copy — the drift this file
// exists to prevent would otherwise reappear between the real seam and its
// mock. The OS-touching part it leans on (`rasterImageExtensions`) is itself
// behind an aliased module, so e2e still gets the mocked list.

import { rasterImageExtensions } from "./imageFormats";
import type { PickerKind } from "./lastDirectory";

/**
 * What one tool's file input accepts: the directory-memory key, the
 * extension filter, and whether the tool takes one file or many.
 *
 * Named, rather than inlined into each picker, because two things consume
 * it — the picker below and the drop target in [`./fileDrop.ts`]. Declaring
 * the extension set twice would let the two input routes drift apart the
 * first time one of them changed.
 *
 * `extensions` is a thunk because one source reads its list from Rust at
 * call time (see `RASTER_IMAGE`), so the set isn't always known up front.
 *
 * **Every extension list here is advisory.** The OS dialog still offers
 * "All files" and the Rust side re-validates by attempting a decode, which
 * is how an exotic-but-supported container gets through. A drop has no
 * such escape hatch — see `fileDrop.ts` for what that changes.
 */
export interface FileSource {
  kind: PickerKind;
  /** Filter name shown in the OS dialog. */
  label: string;
  /** Whether the owning tool takes more than one file. */
  multiple: boolean;
  extensions: () => string[] | Promise<string[]>;
}

/** Covers the common containers ffmpeg's standard GPL build can demux. */
const VIDEO_EXTENSIONS = [
  "mp4",
  "m4v",
  "mov",
  "mkv",
  "webm",
  "avi",
  "3gp",
  "3g2",
  "ts",
  "mts",
  "m2ts",
  "mxf",
  "flv",
  "ogv",
  "wmv",
  "asf",
  "vob",
  "divx",
  "mpg",
  "mpeg",
];

/** PDF → Images. */
export const PDF_FILE: FileSource = {
  kind: "pdf",
  label: "PDF",
  multiple: false,
  extensions: () => ["pdf"],
};

/** Images → PDF. Narrower than the converter's set: these are the formats
 * the PDF assembler embeds. */
export const IMAGE_FILES: FileSource = {
  kind: "image",
  label: "Images",
  multiple: true,
  extensions: () => ["png", "jpg", "jpeg", "webp"],
};

/** Image Format Converter + Image Compress. Every raster format the
 * converter decodes, plus SVG. */
export const CONVERTIBLE_IMAGES: FileSource = {
  kind: "image",
  label: "Images",
  multiple: true,
  extensions: () => [
    "png",
    "jpg",
    "jpeg",
    "webp",
    "bmp",
    "tif",
    "tiff",
    "gif",
    "ico",
    "tga",
    "pbm",
    "pgm",
    "ppm",
    "pnm",
    "qoi",
    "svg",
  ],
};

/** Image Crop / Image Resize. Crop output preserves the source format, so
 * this is the *encodable* raster set — fetched from the backend so it can't
 * drift from the Rust `RasterFormat` list. */
export const RASTER_IMAGE: FileSource = {
  kind: "image",
  label: "Images",
  multiple: false,
  extensions: rasterImageExtensions,
};

/** Audio Format Converter. Every format Symphonia decodes with the feature
 * flags enabled in `multitool-core`. */
export const CONVERTIBLE_AUDIO: FileSource = {
  kind: "audio",
  label: "Audio",
  multiple: true,
  extensions: () => [
    "mp3",
    "wav",
    "flac",
    "ogg",
    "oga",
    "m4a",
    "mp4",
    "aac",
    "aiff",
    "aif",
    "caf",
    "mkv",
    "webm",
  ],
};

/** Audio Trimmer. Restricted to what we can round-trip back to the source
 * format — the trimmer's contract is "output preserves source format", and
 * we have encoders only for these. */
export const AUDIO_FILE: FileSource = {
  kind: "audio",
  label: "Audio",
  multiple: false,
  extensions: () => ["mp3", "wav", "flac", "ogg", "oga"],
};

/** Video Trimmer / Video Compress / Audio Extractor. */
export const VIDEO_FILE: FileSource = {
  kind: "video",
  label: "Video",
  multiple: false,
  extensions: () => VIDEO_EXTENSIONS,
};

/** Video Format Converter. */
export const VIDEO_FILES: FileSource = {
  kind: "video",
  label: "Video",
  multiple: true,
  extensions: () => VIDEO_EXTENSIONS,
};
