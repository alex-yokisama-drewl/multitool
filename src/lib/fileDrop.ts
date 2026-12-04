// Drag-and-drop file input for tool screens.
//
// The OS-touching seam for dropping, mirroring `./system.ts` for picking:
// Playwright swaps this module for a mock, because Tauri's drag-drop event
// has no equivalent in a plain browser.
//
// **Tool screens only.** A dropped PNG is valid input for resize, crop,
// compress, format-convert and images-to-PDF, so a dashboard drop would need
// a rule for choosing between them. You pick a tool first, then drop. The
// listener is registered by the mounted tool, so the dashboard — which
// registers none — simply ignores drops.

import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { FileSource } from "./fileSources";
import { rememberDirectory } from "./lastDirectory";
import { fileName } from "./utils";

export interface FileDrop {
  /** True while a drag is over the window. Drives the drop-target styling. */
  isOver: boolean;
  /**
   * Set when a drop was adjusted rather than taken as-is — today, when a
   * single-input tool had to narrow a multi-file drop. Render it near the
   * input. Cleared when the next drop arrives.
   */
  notice: string | null;
  dismissNotice: () => void;
}

/**
 * Accept dropped files on behalf of the mounted tool.
 *
 * `onFiles` receives absolute paths, already narrowed to what `source`
 * accepts in number, and is only called when there is at least one.
 *
 * **Nothing is filtered by extension, deliberately.** The picker's filters
 * are advisory — the OS dialog still offers "All files" and Rust re-validates
 * by attempting a decode — so gating drops on extension would make the two
 * input routes behave differently for the same file. A file the tool can't
 * read gets the tool's own honest decode error either way. Don't add a gate
 * here without changing the picker to match.
 */
export function useFileDrop(
  source: FileSource,
  onFiles: (paths: string[]) => void,
): FileDrop {
  const [isOver, setIsOver] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Held in refs so a tool passing an inline callback doesn't tear down and
  // re-register the OS listener on every render. Written in an effect rather
  // than during render: a drop can only arrive long after the commit, so
  // there is no reason to mutate during rendering.
  const onFilesRef = useRef(onFiles);
  const sourceRef = useRef(source);
  useEffect(() => {
    onFilesRef.current = onFiles;
    sourceRef.current = source;
  }, [onFiles, source]);

  useEffect(() => {
    // `getCurrentWebview()` reads Tauri's injected globals and throws without
    // them. That is every non-Tauri runtime: component tests in jsdom, and
    // anything rendering the tool outside the app shell. Dropping is an OS
    // facility, so having none there is correct rather than a failure — and
    // without this guard the throw lands inside a passive effect, which
    // surfaces as an unrelated-looking crash in whichever tool is on screen.
    // Playwright doesn't rely on this: it swaps the whole module.
    if (!("__TAURI_INTERNALS__" in window)) return undefined;

    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsOver(true);
          return;
        }
        if (payload.type === "leave") {
          setIsOver(false);
          return;
        }
        setIsOver(false);
        const { kind, multiple } = sourceRef.current;
        const paths = payload.paths;
        const first = paths[0];
        if (first === undefined) return;

        // A multi-select dialog can only span one folder and a drop usually
        // does too, so the first path answers "where are you working?" the
        // same way a pick does.
        rememberDirectory(kind, first);

        if (multiple) {
          setNotice(null);
          onFilesRef.current(paths);
          return;
        }
        // Single-input tool: take the first and say so, rather than dropping
        // the extras silently or refusing work the user plainly wants done.
        setNotice(
          paths.length > 1
            ? `Dropped ${String(paths.length)} files — using ${fileName(first)}.`
            : null,
        );
        onFilesRef.current([first]);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const dismissNotice = useCallback(() => {
    setNotice(null);
  }, []);
  return { isOver, notice, dismissNotice };
}
