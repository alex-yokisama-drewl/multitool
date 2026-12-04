# Multitool — Adding a Tool

> Playbook for adding a new tool to the registry. The conceptual patterns these steps embody live in [ARCHITECTURE.md](ARCHITECTURE.md); per-tool working docs live in [plans/](plans/). The first tool to follow this playbook end-to-end is **PDF → Images** (commits `c2…c10` on `feat/pdf-to-images`) — every "see X" link below points at the live reference.

## When to read this

Read this when adding a new tool to the registry. Each tool gets a **single ephemeral working doc** at `docs/plans/<TOOL_NAME>.md` — built in two phases (brief → plan), then deleted once the tool ships. Tools are meant to be self-describing in code.

## What "adding a tool" should look like

A new tool is meant to be **two new folders + two import lines + tests**, with no edits to shared shell or routing code. If you find yourself editing a shared file for anything other than the two registry imports (and adjusting the Dashboard test to assert the new tile, which belongs to the registry contract), stop — that's a sign something belongs in a shared surface, and merits an entry in [DECISIONS.md](DECISIONS.md) explaining why.

## Steps

### 1. Write the working doc

`docs/plans/<TOOL_NAME>.md` — a single working doc per tool, built in two phases:

1. **Assignment brief first.** Inputs, options, output naming, edge cases, acceptance. Use the template at the bottom. Confirm with the user before moving to the next phase.
2. **Then expand into a plan.** Extend (or partly replace) the brief with a list of commit-sized tasks.

### Keep the plan live

**Update the plan after every commit, in-place.** Flip the row from `pending` to `done`, paste the commit SHA, and add a one-line note on anything surprising — a workaround, a gotcha caught during testing, a follow-up the next commit needs to remember. A fresh Claude (or human) session has to be able to read this doc and pick up exactly where the last one stopped, without rummaging through `git log` or re-deriving the plan. Commits that touch any working doc are cheap; commits where the doc lags behind the code are expensive when the next session has to reconstruct state.

This rule applies to every doc under `docs/plans/`.

Architectural choices that emerge mid-build go to [DECISIONS.md](DECISIONS.md), not the plan. **Delete the working doc when the tool ships.**

### 2. Create the Rust modules

A tool spans two folders: a pure-logic module in `multitool-core` and a thin Tauri-aware wrapper in the shell.

- **In `multitool-core`** (`multitool-core/src/tools/<tool_id>/`):
  - `convert.rs` — `pub fn convert(input, opts, on_page, cancel) -> AppResult<Summary>`. No tauri imports. Pure logic always lives here regardless of dep weight — see [DECISIONS.md](DECISIONS.md) → "Heavy deps allowed in `multitool-core`".
  - `job.rs` (or equivalent) — orchestrates the end-to-end run from a file path: file I/O, deriving the output dir via [`multitool_core::fs::unique_path`][unique_path], threading `convert`'s streaming callback into the [`PageWriter`][writer-ref] (or your tool's equivalent writer). The Tauri command in step 3 is a thin shim over this — keep behaviour worth testing here, not in the shell.
  - `mod.rs` — public re-exports kept small (types + entry points only).
- **In the Tauri shell** (`src-tauri/src/tools/<tool_id>/`):
  - `mod.rs` — `#[tauri::command]` entry points. Pattern: register the JobId, run the orchestrator on a `spawn_blocking` thread, wire the streaming callback to `app.emit("tool:progress", …)`, emit `tool:complete` / `tool:error` after the join, return `Result<JobResult, AppError>` so `invoke` itself carries the success/error. Worked example: [`src-tauri/src/tools/pdf_to_images/mod.rs`](../src-tauri/src/tools/pdf_to_images/mod.rs).
- For multi-output tools (1 input → N outputs), use the streaming `on_page` callback pattern — see [DECISIONS.md](DECISIONS.md) → "Streaming `on_page` callback".

[unique_path]: ../src-tauri/multitool-core/src/fs.rs
[writer-ref]: ../src-tauri/multitool-core/src/tools/pdf_to_images/writer.rs

Tests:
- Unit tests on the pure `convert` covering options, edge cases, and every error variant (target ≥80% line cov — see [ARCHITECTURE.md §4](ARCHITECTURE.md#4-testing-strategy)). PDF → Images' `convert.rs` hit 90.5%.
- Unit tests on the orchestrator covering happy path, cancellation mid-run leaving partial output, missing input, typed-error propagation, and output-dir collision through `unique_path`.
- **No shell-side tests.** CI + lefthook both run `cargo test -p multitool-core --all-targets`; the Tauri shell's test exe can't launch on the Windows runner (see [DECISIONS.md](DECISIONS.md) → "Workspace split"). Anything worth testing must live in `multitool-core`.

### 3. Register the Rust commands

- Add `pub mod <tool_id>;` in [../src-tauri/src/tools/mod.rs](../src-tauri/src/tools/mod.rs)
- Append the tool's `#[tauri::command]` functions to the `generate_handler!` call in `register_commands`
- That should be the only edit to a shared Rust file. `generate_handler!` is compile-time-checked, so a mismatch fails `cargo build` before any UI loads.

### 4. Wire IPC through `src/lib/`

All `@tauri-apps/api` calls live in [../src/lib/](../src/lib/). Tool components import wrappers from `src/lib/`, never `@tauri-apps/api` directly. This is the seam Playwright mocks for e2e (step 7).

Per-tool wrapper (one per tool command):
- File: `src/lib/tools/<toolName>.ts`
- Pattern: generate a JobId via `crypto.randomUUID()` internally (callers never see it), subscribe to `tool:progress` filtered by JobId, await `invoke<JobResult>("convert_<tool>", { jobId, path, opts })` so the invoke promise carries completion/error directly. Thread an `AbortSignal` through `cancel_job` on abort. Use `try { … } finally { unlisten(); }` so the listener can't leak on the error path.
- Wire shape: `JobResult` keeps Rust snake_case (`output_dir`, `page_count`, `duration_ms`) — a thin shape adapter, no renames to drift on.
- Worked example: [`src/lib/tools/pdfToImages.ts`](../src/lib/tools/pdfToImages.ts) + tests in [`pdfToImages.test.ts`](../src/lib/tools/pdfToImages.test.ts).

System-level wrappers (file picker, reveal-in-folder) live in [`src/lib/system.ts`](../src/lib/system.ts) — extend that file rather than importing `@tauri-apps/plugin-*` from components.

### 5. Create the frontend module

- Folder: `src/tools/<tool-id>/`
- Files:
  - `index.ts` — exports `Tool` metadata (`{ id, name, description, category, color, route, component }`). `category` is the file type the tool handles (`"pdf"`, `"image"`, …) — tiles on the dashboard are grouped by category. If your tool fits an existing category, no shared edit is needed; introducing a brand-new category means extending the `ToolCategory` union + `toolCategories` list in [../src/tools/registry.ts](../src/tools/registry.ts) (a deliberate, narrow shared edit, not a registry-pattern violation). `color` is a soft tile-background token from the `TileColor` union in the same file; the actual color values live as `--tile-<name>` / `--tile-<name>-fg` pairs in [../src/app/globals.css](../src/app/globals.css). Repeats across tools are fine; pick one that's visually distinct from neighbours in the same category. Add a new color = add the CSS-var pair + extend the union.
  - `<ToolName>.tsx` — presentational; all IPC goes through wrappers in `src/lib/`. State machine pattern recommended: `idle → picked → running → done | error` with the error arm preserving the picked file so the user can retry without re-picking. Worked example: [`src/tools/pdf-to-images/PdfToImages.tsx`](../src/tools/pdf-to-images/PdfToImages.tsx).
  - `types.ts` — thin re-exports of the wrapper's types so the tool folder is self-describing.
  - `prefs.ts` *(when the tool has options worth remembering)* — the tool's remembered settings, declared with `definePrefs` from [`src/lib/prefs.ts`](../src/lib/prefs.ts). Schemas live in the tool's folder, so this needs no shared edit. Decide per option: remember what expresses *how the user works* (format, quality, fit mode), not what is derived from *the file in front of them* (crop rect, trim window, source dimensions). Use `numberIn` only for slider-backed values; a free-typed number field wants `finiteNumber`, since clamping on read fights the user mid-keystroke. Rules and the full per-tool rationale: [DECISIONS.md](DECISIONS.md) → "What tool options are remembered, and what isn't". The tool's `reset()` should clear job state only — never the options.
- Use primitives from [`src/components/ui/`](../src/components/ui/) (shadcn) and shared components in [`src/components/`](../src/components/) — don't reach into another tool's folder.
- shadcn primitives generate on demand: `pnpm dlx shadcn add <name>`. After generating, the project gates (especially `prefer-nullish-coalescing`) may require a one-line tweak in the generated file — expected, not a code-smell.

### 6. Register the frontend tool

- Add the import + array entry in [../src/tools/registry.ts](../src/tools/registry.ts)
- Update [../src/app/Dashboard.test.tsx](../src/app/Dashboard.test.tsx) to assert the new tile (the test belongs to the registry contract).
- That should be the only edits to shared frontend files.

### 7. Add code-validating tests

| Layer | Runner | What to cover |
| --- | --- | --- |
| Rust pure (`convert.rs`) | `cargo test -p multitool-core` | Inputs, options, edge cases, every error variant. ≥80% line cov. |
| Rust orchestrator (`job.rs`) | `cargo test -p multitool-core` | Happy path, cancellation, missing input, typed errors, `unique_path` collision. |
| TS IPC wrapper | Vitest, `@tauri-apps/api/{core,event}` mocked via `vi.hoisted` | Invokes the right command, progress filtered by JobId, listener unsubscribed on both success + error, AbortSignal abort → `cancel_job`, error envelope round-trip. |
| React component | Vitest + Testing Library, `@/lib/*` mocked | Defaults render, options forwarded, progress text renders, error envelope renders, Cancel aborts the signal. |
| React component, any tool taking files | Same | Nothing extra for dropping itself — `useFileDrop` no-ops without Tauri's globals. But importing `@/lib/fileSources` (which `FileDropTarget` does) pulls `rasterImageExtensions` in transitively, so if the test mocks `@/lib/imageFormats` it must export it, even when the tool uses a different `FileSource`. Without it the tool fails to render and the error says nothing about dropping. |
| React component, tools with a `prefs.ts` | Same, plus `@tauri-apps/api/core`'s `invoke` mocked via `vi.hoisted` | Remembered values render instead of defaults, a junk stored value falls back without taking the good fields with it, and `reset()` keeps the options. Mock at the Tauri seam rather than at `@/lib/settings`, so the real prefs plumbing is exercised; drive hydration with a `load_settings` response. Worked example: [`PdfToImages.test.tsx`](../src/tools/pdf-to-images/PdfToImages.test.tsx). |

[`tests/setup.ts`](../tests/setup.ts) resets the prefs store before every test, so one test's option change can't leak into the next one's "renders its defaults" assertion. It imports the store lazily — a top-level import there would instantiate `@tauri-apps/api/core` before a test file's `vi.mock` could register, and the mock would silently never apply.

### 8. Stop. Ask the user for a manual smoke session.

**Before you write the Playwright spec, pause and ask the user to smoke-test the tool in `pnpm tauri dev`.** Unit + component tests verify code paths — only a real session in the actual app verifies the *feature*: that the OS picker lands the right path, progress events render legibly under real timing, "Open output folder" reveals what it should, mid-job cancel leaves no junk on disk, and real-codec / real-file-shape quirks the unit fixtures can't synthesize behave sensibly. **Catching a bug at the e2e-spec stage encodes the bug into a passing test future-you will trust** — so the bug becomes permanent. Catching it via the manual session means the next commit fixes the actual behaviour, and the e2e spec written afterwards locks in the correct shape.

When you ask, list the specific scenarios worth eyeballing — don't punt with "give it a try". A useful ask sounds like:
- Golden happy path, end-to-end.
- One or two edge cases the unit fixtures can't reach — real-codec quirks for media tools, mid-job cancel + partial cleanup, error envelopes for a deliberately-broken input.
- Cancel during a long-running operation if the tool has one.
- Anything that depends on platform-native behaviour (file pickers, reveal-in-folder, drag-and-drop).

Only proceed to step 9 once the user confirms the manual session is done. If the smoke surfaces a bug, fix it in a new commit *before* writing the e2e spec — the e2e is for locking in known-good behaviour, not for catching regressions in code the user hasn't yet validated.

### 9. Add the E2E happy-path Playwright spec

One spec at `tests/e2e/<tool>.spec.ts` covering the golden flow only: dashboard → tile → form/picker → success state visible. Failure paths stay at the unit level — the spec exists to prove the happy path is wired all the way through, not to re-validate logic the unit + component tests already cover.

E2E mocking: the wrappers under `src/lib/` get swapped for `tests/e2e/mocks/*.ts` via a Vite alias gated on `VITE_E2E=true` (set on `playwright.config.ts → webServer.env`; alias logic in [`vite.config.ts`](../vite.config.ts)). New tools that need different e2e mocks add a sibling file under `tests/e2e/mocks/` and extend the alias map. Mocks are typed against the real wrapper signatures so drift surfaces as a tsc error.

### 10. Run the pre-PR checklist

See [../CLAUDE.md → Per-PR checklist](../CLAUDE.md). Short version: fmt → clippy (workspace) → `cargo test -p multitool-core --all-targets` → pnpm lint/typecheck/test → `pnpm tauri build --no-bundle` → `pnpm test:e2e`. CI is the cross-OS truth: linux-local gates can pass while Windows/macOS regress on native-dep code, so any "path-shaped" commit (new native deps, build scripts, FS code) deserves a CI sweep before stacking more work on top.

## Shared surfaces

A new tool should consume from these, not duplicate.

| Surface | Location | Notes |
| --- | --- | --- |
| Error type | `multitool_core::error::AppError` | Variants: `FileNotFound`, `PermissionDenied`, `UnsupportedFormat`, `ProcessingFailed { detail }`, `Encrypted`, `Cancelled`. Serialized as `{ kind, message }` to the webview. Add a new variant only when the UI branches on it; otherwise use `ProcessingFailed { detail }`. |
| Image decode (EXIF-aware) | [`multitool_core::image`](../src-tauri/multitool-core/src/image/mod.rs) | `decode_oriented(source_ext, bytes) -> AppResult<DynamicImage>` applies any EXIF orientation tag the decoder exposes; falls back to extension-based format detection when bytes-sniffing is inconclusive (TGA has no magic). `image_to_app_err(err)` is the companion variant mapper. `images_to_pdf`, `image_format_converter`, and `image_crop` route through this. |
| Encodable raster format set | [`multitool_core::image::RasterFormat`](../src-tauri/multitool-core/src/image/raster_format.rs) | The formats the pipeline can both decode AND encode (PNG/JPEG/WebP/BMP/TIFF) + per-variant metadata (`extensions`, `default_extension`, `image_format`, `supports_alpha`, `from_extension`). Served to the frontend by the `supported_raster_formats` command. Don't hard-code this list — add a variant here and consumers follow. |
| Supported-format query (IPC) | `crate::system::supported_raster_formats` + [`src/lib/imageFormats.ts`](../src/lib/imageFormats.ts) | Backend-served `RasterFormatDescriptor[]`; frontend reads via the memoized `getRasterFormats()` / `rasterImageExtensions()`. The picker filters + the converter's output dropdown consume this so the format list lives in exactly one place (Rust). |
| Path + duplicate-name helpers (pure) | [`multitool-core/src/fs.rs`](../src-tauri/multitool-core/src/fs.rs) | `unique_path(target) -> PathBuf` resolves `foo` → `foo (1)` on collision; not race-safe (single-thread only). Multi-dot stems: suffix lands before the trailing extension (`foo.tar.gz` → `foo.tar (1).gz`). |
| Tauri-aware path helpers | [../src-tauri/src/fs/](../src-tauri/src/fs/) | Reserved for resolution that genuinely needs Tauri APIs (e.g. app-data dir). Empty so far. |
| Cancellation | `multitool_core::ipc::JobRegistry` + the `cancel_job` command | `registry.register(jobId)` returns a `CancellationToken`; check it between work units. `cancel_job(jobId)` triggers it and is idempotent. |
| Tauri shim helper | [`crate::ipc::run_streaming_job`](../src-tauri/src/ipc/streaming_job.rs) | Wraps the register → `spawn_blocking` → emit-progress → unregister → emit-complete/error dance every tool's `#[tauri::command]` shim used to repeat. Each shim passes a `run` closure that calls its `run_job` with the supplied cancel + emit. Tools' `run_job` should take args in `(inputs, opts, cancel, on_progress)` order to keep the closure trivial. |
| Pdfium singleton | `multitool_core::pdfium::instance()` | Process-wide; never call `Pdfium::new` directly (would panic on the second call). See [DECISIONS.md](DECISIONS.md) → "Pdfium is a process-wide singleton". |
| TS IPC wrappers | [../src/lib/tools/](../src/lib/tools/) | One file per tool: `<toolName>.ts`. Pattern + worked example in step 4. |
| System-level OS wrappers | [`src/lib/system.ts`](../src/lib/system.ts) | `pickPdfFile()`, `revealInFolder(path)`, `pickImageFiles()` / `pickConvertibleImages()` / `pickRasterImage()`, `imageAssetUrl()`, `allowMediaPreview()`. Extend here when a tool needs picker / dialog / opener; don't import `@tauri-apps/plugin-*` from components. New pickers go through the `pickOne` / `pickMany` helpers so they inherit directory memory. |
| Remembered settings | [`src/lib/prefs.ts`](../src/lib/prefs.ts) | `definePrefs(key, defaults, sanitizers)` → `use()` / `read()` / `write()`. One key per group. Every stored value is `unknown`: each field needs a sanitizer (`oneOf`, `numberIn`, `finiteNumber`, `bool`, `nonEmptyString`) that falls back to the default. Persisted via `@/lib/settings` → the `load_settings` / `save_settings` commands. |
| Last-used directory | [`src/lib/lastDirectory.ts`](../src/lib/lastDirectory.ts) | Keyed by picker media kind, applied inside `system.ts`. **A tool gets this for free by calling an existing picker** — don't wire it per tool. A genuinely new picker adds its filter to `system.ts` via `pickOne` / `pickMany` with the right kind. |
| Path / filename utilities | [`src/lib/utils.ts`](../src/lib/utils.ts) | `cn()` for class merging, `fileName(path)` + `fileStem(path)` for display. `fileStem` mirrors Rust's `Path::file_stem` (multi-dot stems keep all but the last extension). |
| Tauri plugins baseline | `tauri-plugin-dialog`, `tauri-plugin-opener` | Already registered in [../src-tauri/src/lib.rs](../src-tauri/src/lib.rs); capabilities granted in [../src-tauri/capabilities/default.json](../src-tauri/capabilities/default.json). Add a new plugin only with a written DECISIONS entry and the narrowest capability grant. |
| shadcn UI primitives | [../src/components/ui/](../src/components/ui/) | `button`, `input`, `label`, `progress`, `radio-group` ship today. Generate more on demand via `pnpm dlx shadcn add <name>`. |
| Shared components (FilePicker, JobProgress, …) | [../src/components/](../src/components/) | None yet — bias toward inlining in the tool folder until the same shape shows up in a second tool. |
| Vitest test setup | [../tests/setup.ts](../tests/setup.ts) | Wires jest-dom + Testing Library's `afterEach(cleanup)` (needed because vitest runs `globals: false`). |

When a tool needs something not in this list, decide: (a) one-off inside the tool's folder, or (b) extract to a shared surface. Bias toward (a) until you see the pattern twice — see [../CLAUDE.md → Scope discipline](../CLAUDE.md).

## Per-tool brief template

Save as `docs/plans/<TOOL_NAME>.md`. Ephemeral — extended into a task plan during build, deleted when the tool ships. Keep it short and implementation-flavored.

```markdown
# Tool: <Name>

## Summary
One sentence.

## Inputs
- ...

## Options
| Option | Type | Default | Notes |
| --- | --- | --- | --- |

## Output
- Location:
- Naming:
- Duplicate handling: per [../ARCHITECTURE.md §3.3](../ARCHITECTURE.md#33-file-io-conventions)

## UX flow
Dashboard → <Tool> → Result. Note non-default flows + cancellation behavior.

## Edge cases
- ...

## Acceptance
- [ ] ...
```
