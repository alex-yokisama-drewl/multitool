import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import { hydratePrefs, resetPrefsForTest } from "./prefs";
import {
  ancestorsOf,
  directoryCandidates,
  rememberDirectory,
} from "./lastDirectory";

async function hydrateWith(entries: Record<string, unknown>) {
  mocks.invoke.mockImplementation((command: string) =>
    command === "load_settings"
      ? Promise.resolve({ version: 1, entries })
      : Promise.resolve(undefined),
  );
  await hydratePrefs();
}

beforeEach(() => {
  resetPrefsForTest();
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
});

describe("directoryCandidates", () => {
  it("offers nothing before anything has been picked", () => {
    expect(directoryCandidates("image")).toEqual([]);
  });

  it("prefers the kind's own directory over the global fallback", async () => {
    await hydrateWith({
      "app:last-directory": {
        document: "/home/a/photos",
        any: "/home/a/videos",
      },
    });
    expect(directoryCandidates("image")).toEqual([
      "/home/a/photos",
      "/home/a/videos",
    ]);
  });

  it("falls back to the last directory used anywhere for an unused kind", async () => {
    await hydrateWith({ "app:last-directory": { any: "/home/a/project" } });
    expect(directoryCandidates("video")).toEqual(["/home/a/project"]);
  });

  it("deduplicates when the kind directory is also the global one", async () => {
    await hydrateWith({
      "app:last-directory": { audio: "/home/a/music", any: "/home/a/music" },
    });
    expect(directoryCandidates("audio")).toEqual(["/home/a/music"]);
  });

  it("drops a value a corrupt document left as the wrong type", async () => {
    await hydrateWith({
      "app:last-directory": { document: 42, any: "/home/a/ok" },
    });
    expect(directoryCandidates("image")).toEqual(["/home/a/ok"]);
  });
});

describe("rememberDirectory", () => {
  it("records the picked file's directory under its kind and globally", async () => {
    await hydrateWith({});
    rememberDirectory("image", "/home/a/photos/shot.png");

    expect(directoryCandidates("image")).toEqual(["/home/a/photos"]);
    expect(directoryCandidates("video")).toEqual(["/home/a/photos"]);
  });

  it("keeps kinds independent", async () => {
    await hydrateWith({});
    rememberDirectory("image", "/home/a/photos/shot.png");
    rememberDirectory("video", "/home/a/clips/take.mp4");

    // The image memory survives a later video pick — that separation is
    // the whole point of keying on media kind.
    expect(directoryCandidates("image")).toEqual([
      "/home/a/photos",
      "/home/a/clips",
    ]);
    expect(directoryCandidates("video")).toEqual(["/home/a/clips"]);
  });

  it("overwrites the kind's previous directory", async () => {
    await hydrateWith({});
    rememberDirectory("pdf", "/home/a/one/x.pdf");
    rememberDirectory("pdf", "/home/a/two/y.pdf");

    expect(directoryCandidates("pdf")).toEqual(["/home/a/two"]);
  });

  it("handles Windows-style paths", async () => {
    await hydrateWith({});
    rememberDirectory("video", "C:\\Users\\a\\Videos\\take.mp4");

    expect(directoryCandidates("video")).toEqual(["C:\\Users\\a\\Videos"]);
  });

  it("ignores a bare filename with no directory part", async () => {
    await hydrateWith({});
    rememberDirectory("image", "shot.png");

    expect(directoryCandidates("image")).toEqual([]);
  });

  it("shares one directory between pdf and image", async () => {
    await hydrateWith({});
    rememberDirectory("pdf", "/home/a/reports/q3.pdf");

    // The round trip this exists for: split a PDF, then combine the pages
    // back. Images → PDF lands beside the PDF instead of wherever images
    // were last touched.
    expect(directoryCandidates("image")).toEqual(["/home/a/reports"]);
  });

  it("lets the newer of a pdf / image pick win for both", async () => {
    await hydrateWith({});
    rememberDirectory("image", "/home/a/photos/shot.png");
    rememberDirectory("pdf", "/home/a/reports/q3.pdf");

    expect(directoryCandidates("image")).toEqual(["/home/a/reports"]);
    expect(directoryCandidates("pdf")).toEqual(["/home/a/reports"]);
  });

  it("keeps the document slot clear of audio and video picks", async () => {
    await hydrateWith({});
    rememberDirectory("image", "/home/a/photos/shot.png");
    rememberDirectory("video", "/home/a/clips/take.mp4");

    // `any` trails the video pick, but the document slot still points at
    // the images — nothing round-trips between those kinds.
    expect(directoryCandidates("pdf")).toEqual([
      "/home/a/photos",
      "/home/a/clips",
    ]);
  });
});

describe("ancestorsOf", () => {
  it("climbs to the root, nearest first, without naming the root", () => {
    expect(ancestorsOf("/home/a/work/pages")).toEqual([
      "/home/a/work",
      "/home/a",
      "/home",
    ]);
  });

  it("climbs Windows paths without naming the drive", () => {
    expect(ancestorsOf("C:\\Users\\a\\Photos\\raw")).toEqual([
      "C:\\Users\\a\\Photos",
      "C:\\Users\\a",
      "C:\\Users",
    ]);
  });

  it("offers nothing above a directory sitting at the root", () => {
    expect(ancestorsOf("/home")).toEqual([]);
    expect(ancestorsOf("/")).toEqual([]);
  });

  it("offers nothing for a path with no directory part", () => {
    expect(ancestorsOf("shot.png")).toEqual([]);
  });
});
