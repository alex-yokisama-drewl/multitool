import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DragDropEvent } from "@tauri-apps/api/webview";

const mocks = vi.hoisted(() => ({
  onDragDropEvent: vi.fn(),
  rememberDirectory: vi.fn(),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: mocks.onDragDropEvent }),
}));
vi.mock("./lastDirectory", () => ({
  rememberDirectory: mocks.rememberDirectory,
}));

import { useFileDrop } from "./fileDrop";
import type { FileSource } from "./fileSources";

const SINGLE: FileSource = {
  kind: "video",
  label: "Video",
  multiple: false,
  extensions: () => ["mp4"],
};
const MANY: FileSource = { ...SINGLE, multiple: true };

/// Fires whatever the hook registered, as the OS would.
let emit: (payload: DragDropEvent) => void;
const unlisten = vi.fn();

function Probe({
  source,
  onFiles,
}: {
  source: FileSource;
  onFiles: (paths: string[]) => void;
}) {
  const { isOver, notice } = useFileDrop(source, onFiles);
  return (
    <div>
      <span data-testid="over">{String(isOver)}</span>
      <span data-testid="notice">{notice ?? ""}</span>
    </div>
  );
}

async function mount(source: FileSource, onFiles: (paths: string[]) => void) {
  const view = render(<Probe source={source} onFiles={onFiles} />);
  // Let the registration promise resolve so `emit` is wired.
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

function drop(paths: string[]) {
  act(() => {
    emit({ type: "drop", paths, position: { x: 0, y: 0 } } as DragDropEvent);
  });
}

beforeEach(() => {
  // The hook skips registration when Tauri's globals are absent (see the
  // guard in fileDrop.ts). These tests are the "running under Tauri" case,
  // so stand the marker up; the webview module itself is mocked above.
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  mocks.rememberDirectory.mockReset();
  unlisten.mockReset();
  mocks.onDragDropEvent.mockReset().mockImplementation((handler: unknown) => {
    emit = (payload: DragDropEvent) => {
      (handler as (e: { payload: DragDropEvent }) => void)({ payload });
    };
    return Promise.resolve(unlisten);
  });
});

describe("useFileDrop", () => {
  it("hands every dropped path to a multi-input tool", async () => {
    const onFiles = vi.fn();
    await mount(MANY, onFiles);
    drop(["/a/one.mp4", "/a/two.mkv"]);

    expect(onFiles).toHaveBeenCalledWith(["/a/one.mp4", "/a/two.mkv"]);
    expect(screen.getByTestId("notice")).toHaveTextContent("");
  });

  it("narrows to the first file for a single-input tool and says so", async () => {
    const onFiles = vi.fn();
    await mount(SINGLE, onFiles);
    drop(["/a/one.mp4", "/a/two.mp4", "/a/three.mp4"]);

    expect(onFiles).toHaveBeenCalledWith(["/a/one.mp4"]);
    // Silently discarding the extras is the thing this notice exists to
    // avoid — the count and the chosen name both have to be in it.
    expect(screen.getByTestId("notice")).toHaveTextContent(
      "Dropped 3 files — using one.mp4.",
    );
  });

  it("says nothing when a single-input tool got exactly one file", async () => {
    const onFiles = vi.fn();
    await mount(SINGLE, onFiles);
    drop(["/a/one.mp4"]);

    expect(onFiles).toHaveBeenCalledWith(["/a/one.mp4"]);
    expect(screen.getByTestId("notice")).toHaveTextContent("");
  });

  it("clears a stale notice on the next drop", async () => {
    const onFiles = vi.fn();
    await mount(SINGLE, onFiles);
    drop(["/a/one.mp4", "/a/two.mp4"]);
    expect(screen.getByTestId("notice")).not.toHaveTextContent("");

    drop(["/a/three.mp4"]);
    expect(screen.getByTestId("notice")).toHaveTextContent("");
  });

  it("does not filter by extension — Rust is the only authority on decoding", async () => {
    const onFiles = vi.fn();
    await mount(MANY, onFiles);
    drop(["/a/notes.docx", "/a/clip.mp4"]);

    // The picker's filters are advisory (the dialog offers "All files"), so
    // gating here would make the two input routes disagree on the same file.
    expect(onFiles).toHaveBeenCalledWith(["/a/notes.docx", "/a/clip.mp4"]);
  });

  it("records the first path's directory, exactly as a pick does", async () => {
    await mount(MANY, vi.fn());
    drop(["/a/photos/one.mp4", "/a/photos/two.mp4"]);

    expect(mocks.rememberDirectory).toHaveBeenCalledWith(
      "video",
      "/a/photos/one.mp4",
    );
  });

  it("ignores an empty drop", async () => {
    const onFiles = vi.fn();
    await mount(MANY, onFiles);
    drop([]);

    expect(onFiles).not.toHaveBeenCalled();
    expect(mocks.rememberDirectory).not.toHaveBeenCalled();
  });

  it("tracks drag-over state for the drop-target styling", async () => {
    await mount(MANY, vi.fn());
    expect(screen.getByTestId("over")).toHaveTextContent("false");

    act(() => {
      emit({
        type: "enter",
        paths: [],
        position: { x: 0, y: 0 },
      } as unknown as DragDropEvent);
    });
    expect(screen.getByTestId("over")).toHaveTextContent("true");

    act(() => {
      emit({ type: "leave" });
    });
    expect(screen.getByTestId("over")).toHaveTextContent("false");
  });

  it("drops the drag-over state once the files land", async () => {
    await mount(MANY, vi.fn());
    act(() => {
      emit({
        type: "enter",
        paths: [],
        position: { x: 0, y: 0 },
      } as unknown as DragDropEvent);
    });
    drop(["/a/one.mp4"]);

    expect(screen.getByTestId("over")).toHaveTextContent("false");
  });

  it("registers nothing when Tauri's globals are absent", async () => {
    // jsdom, a plain browser, anything outside the app shell. Dropping is an
    // OS facility, so having none there is correct — and registering anyway
    // throws inside a passive effect, which surfaces as a crash in whichever
    // tool happens to be on screen.
    vi.unstubAllGlobals();
    await mount(MANY, vi.fn());

    expect(mocks.onDragDropEvent).not.toHaveBeenCalled();
  });

  it("unregisters the OS listener on unmount", async () => {
    const view = await mount(MANY, vi.fn());
    view.unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
