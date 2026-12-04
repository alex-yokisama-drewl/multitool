import { expect, test } from "@playwright/test";

// Drag-and-drop smoke across both tool shapes. `@/lib/fileDrop` is aliased to
// `tests/e2e/mocks/fileDrop.ts` (vite.config.ts → e2eAliases), which exposes
// `window.__e2eDropFiles(paths)` in place of the OS event a plain Chromium
// has no way to produce.
//
// What this proves is the wiring either side of the hook: that paths handed
// over by the OS reach the tool and move it into the state a pick would have
// produced. The narrowing rule itself (first file for a single-input tool,
// plus the notice) is settled against the real hook in
// `src/lib/fileDrop.test.tsx` — the real OS integration is only reachable by
// hand, in `pnpm tauri dev`.

async function dropFiles(
  page: import("@playwright/test").Page,
  paths: string[],
) {
  await page.waitForFunction(() => window.__e2eDropFiles !== undefined);
  await page.evaluate((p) => {
    window.__e2eDropFiles?.(p);
  }, paths);
}

test("a dropped file moves a single-input tool into its picked state", async ({
  page,
}) => {
  await page.goto("/#/tools/pdf-to-images");

  // The picker is never opened — this is the other input route entirely.
  await dropFiles(page, ["/tmp/dropped.pdf"]);

  await expect(page.getByRole("button", { name: /^convert$/i })).toBeVisible();
});

test("dropped files stage a batch in a multi-input tool", async ({ page }) => {
  await page.goto("/#/tools/video-format-converter");

  await dropFiles(page, ["/tmp/one.mp4", "/tmp/two.mkv"]);

  await expect(page.getByRole("button", { name: /^convert$/i })).toBeVisible();
  await expect(page.getByText(/staged \(2\)/i)).toBeVisible();
});

test("the dashboard takes no drops", async ({ page }) => {
  await page.goto("/");

  // Nothing registers a listener there, which is what keeps a dropped PNG
  // from having to guess between resize, crop, compress and the rest.
  await expect(page.getByRole("link", { name: /pdf → images/i })).toBeVisible();
  const registered = await page.evaluate(
    () => window.__e2eDropFiles !== undefined,
  );
  expect(registered).toBe(false);
});
