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

**Acceptance: no extension gate.** Decided against filtering drops by the
tool's extension list. The picker's filters are advisory — the OS dialog
offers "All files" and Rust re-validates by attempting a decode — so a user
can already hand any file to any tool through the picker. Gating the drop
would make the two routes disagree about the same file, and the honest decode
error the tool already produces beats a second, different rejection rule
(@alex-yokisama-drewl, 2026-12-04). `FileSource.extensions` is therefore used
by the picker only; the drop path reads `kind` and `multiple`.

**Multiple files on a single-input tool: take the first and say so.** A short
notice names the count and the file used, so nothing is discarded silently
(@alex-yokisama-drewl, 2026-12-04). Refusing the drop outright was the
alternative, rejected as less forgiving than the situation warrants.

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
| 1 | `fileSources.ts`: name the per-picker `FileSource` triples, pickers consume them | done `298fb89` |
| 2 | `src/lib/fileDrop.ts` + unit tests | done `2147afc` |
| 3 | Wire the single-input tools | done `1d05d04` |
| 4 | Wire the staging tools | done `b8fee8d` |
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

- **No async gate needed after all.** Dropping the extension filter removed
  the one case that would have forced it — `rasterImageExtensions()` is
  resolved from Rust, so an extension gate would have made the drop handler
  async for every tool.

- **`getCurrentWebview()` throws without Tauri's globals**, and the throw
  lands in a passive effect, so it surfaced as all eight PDF→Images tests
  failing rather than as anything to do with dropping. The hook now skips
  registration when `__TAURI_INTERNALS__` is absent — correct on its own terms
  (dropping is an OS facility) and it spared twelve component tests, plus
  every future tool's, from needing a mock. Its own suite stubs the marker.
- **Importing `@/lib/fileSources` pulls `rasterImageExtensions` in
  transitively**, even for a tool whose source never uses it. Any component
  test that mocks `@/lib/imageFormats` must export it or the tool fails to
  render. Bit Image Resize and Image Format Converter; worth a row in
  ADDING_A_TOOL's test table.

## Open

- Verify `onDragDropEvent` needs nothing beyond `core:default` in
  [capabilities](../../src-tauri/capabilities/); `dragDropEnabled` defaults on.
