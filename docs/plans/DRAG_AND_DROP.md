# Drag-and-drop file input

Ephemeral working doc. Delete when this ships.

## Brief

Drop files onto a **tool screen** to feed that tool, as an alternative to its
picker button. Every tool that takes files gets it.

**Not on the dashboard.** A dropped PNG is valid input for resize, crop,
compress, format-convert and images-to-PDF, so a dashboard drop would need a
rule for choosing between them. You pick a tool first, then drop
(@alex-yokisama-drewl, 2026-12-04). No chooser, no routing by extension.

Paste-from-clipboard is deliberately **not** in this change. It shares the
affordance but carries an unsolved question of its own — a pasted image has no
path, so no input directory and no output directory — and is parked in
[BACKLOG.md](BACKLOG.md) until that is settled.

## What a drop must do that a click already does

A picker does more than return paths, and a drop has to match it or the two
input routes drift:

| Picker behaviour | Applies to a drop? |
| --- | --- |
| Returns absolute paths | Yes — Tauri's drag-drop event carries real paths |
| Filters by the tool's extension list | Yes, but see "Acceptance" |
| Records the directory via `rememberDirectory` | Yes — a drop says as much about where you work as a pick |
| Single vs multi-select per tool | Yes — the tool's existing shape decides |

That list is why the extension sets can't be re-declared for dropping: they'd
drift from the pickers the first time one changed. Each picker in
[`system.ts`](../../src/lib/system.ts) already encodes a (kind, extensions,
single/multi) triple; this change names that triple so the picker and the drop
target read the same one.

## Open decisions

**Acceptance.** Picker filters are advisory — the OS dialog still offers "All
files" and Rust re-validates, which is how an exotic-but-supported container
gets through. A drop has no such escape hatch, so the extension gate is the
only gate. Proposed: gate on the tool's extension list, ignore non-matching
files in a multi-file drop, and for a drop where *nothing* matches say so
rather than handing Rust a file it will reject with a worse message. The
picker keeps the All-files route for exotic cases.

**Multiple files on a single-input tool.** Trimmer, crop, compress-video and
PDF→Images take one file. Proposed: refuse the drop with a short message
rather than silently taking the first — silently picking one of several is the
kind of surprise this project avoids elsewhere.

## Shape

- `src/lib/fileDrop.ts` — `useFileDrop(source, onFiles)`, wrapping Tauri's
  `onDragDropEvent`. Owns the extension gate, the `rememberDirectory` call and
  the drag-over state. Lives in `src/lib/` so the Playwright alias swap can
  mock it like every other OS-touching seam.
- `src/lib/system.ts` — the per-picker triples become named `FileSource`
  values that both `pick*` and `useFileDrop` consume.
- Each tool: call the hook, render a drop state. No shared dashboard or
  routing file is edited.

## Commits

| # | Scope | State |
| --- | --- | --- |
| 1 | `fileSources.ts`: name the per-picker `FileSource` triples, pickers consume them | done — SHA below |
| 2 | `src/lib/fileDrop.ts` + unit tests for the gate | pending |
| 3 | Wire the single-input tools | pending |
| 4 | Wire the staging tools | pending |
| 5 | e2e happy path + docs (DECISIONS entry, drop BACKLOG item, drop this doc) | pending |

## Gotchas found

- **The sources had to leave `system.ts`.** `@/lib/system` is swapped for a
  mock under Playwright, so anything a tool imports from it must be
  re-declared in `tests/e2e/mocks/system.ts` — which would have recreated the
  very drift these sources exist to prevent. They live in
  `src/lib/fileSources.ts`, outside the aliased seam; the one OS-touching
  piece they lean on (`rasterImageExtensions`) is itself behind an aliased
  module, so e2e still gets the mocked list.
- **`tests/e2e/settings-memory.spec.ts` is flaky under parallel load**, failing
  roughly one run in three locally and passing in isolation. Pre-existing, not
  from this change — CI hides it with `retries: 2` while local runs use
  `retries: 0`. Likely the write debounce the DECISIONS entry warns about.
  Out of scope here; worth raising separately.

## Open

- `rasterImageExtensions()` is fetched from Rust, so one `FileSource` resolves
  its extensions asynchronously. The hook has to handle an async gate.
- Verify `onDragDropEvent` needs nothing beyond `core:default` in
  [capabilities](../../src-tauri/capabilities/); `dragDropEnabled` defaults on.
