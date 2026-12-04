// Playwright stand-in for the Tauri drag-drop seam.
//
// A plain Chromium has no OS drop event to listen to, so this exposes one a
// spec can fire: `window.__e2eDropFiles([...paths])`.
//
// It deliberately does **not** reproduce the hook's narrowing rule (first
// file for a single-input tool, plus the notice). That rule is settled in
// `src/lib/fileDrop.test.tsx` against the real hook; copying it here would
// give the e2e suite its own drifting version of the thing under test. What
// these specs prove is the wiring either side of it — that the paths the OS
// hands over reach the tool and move it into the right state.

import { useEffect } from "react";
import type { FileSource } from "@/lib/fileSources";

export interface FileDrop {
  isOver: boolean;
  notice: string | null;
  dismissNotice: () => void;
}

declare global {
  interface Window {
    __e2eDropFiles?: (paths: string[]) => void;
  }
}

export function useFileDrop(
  _source: FileSource,
  onFiles: (paths: string[]) => void,
): FileDrop {
  useEffect(() => {
    window.__e2eDropFiles = (paths: string[]) => {
      onFiles(paths);
    };
    return () => {
      delete window.__e2eDropFiles;
    };
  }, [onFiles]);

  return { isOver: false, notice: null, dismissNotice: () => undefined };
}
