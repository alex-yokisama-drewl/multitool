import { Upload, X } from "lucide-react";
import { useFileDrop } from "@/lib/fileDrop";
import type { FileSource } from "@/lib/fileSources";

interface FileDropTargetProps {
  /** The owning tool's input shape — decides one file versus many. */
  source: FileSource;
  /** Receives absolute paths, already narrowed to what `source` accepts. */
  onFiles: (paths: string[]) => void;
}

/**
 * Drop-to-open for one tool screen: the hook, the full-window overlay shown
 * while a drag is in flight, and the notice a narrowed drop leaves behind.
 *
 * Render it anywhere inside the tool — the overlay is fixed to the window
 * because Tauri reports drags for the whole webview rather than per element,
 * so "drop anywhere on this screen" is what the platform gives us. Only the
 * notice appears where this sits, so place it where the tool's other inline
 * messages go.
 *
 * **The prompt names no file type on purpose.** Drops aren't gated by
 * extension (see `useFileDrop`), so promising "drop a video file" would
 * describe a rule that isn't enforced — the tool's own decode error is what
 * actually rejects a file it can't read.
 */
export function FileDropTarget({ source, onFiles }: FileDropTargetProps) {
  const { isOver, notice, dismissNotice } = useFileDrop(source, onFiles);

  return (
    <>
      {isOver && (
        <div
          // Presentational: the drop is handled by the OS listener, not by
          // this element, so there is nothing here to focus or activate.
          aria-hidden
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm"
        >
          <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-lg border-2 border-dashed border-primary p-10 text-center">
            <Upload className="size-8 text-primary" aria-hidden />
            <p className="text-sm font-medium">
              {source.multiple
                ? "Drop files to open them"
                : "Drop a file to open it"}
            </p>
          </div>
        </div>
      )}

      {notice !== null && (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-md border border-border bg-muted p-3 text-sm"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={dismissNotice}
            aria-label="Dismiss"
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
    </>
  );
}
