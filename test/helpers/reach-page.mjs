/**
 * Reaching for a canvas page in a browser test: with a mouse, a page in view
 * alone is never live (#33435), so a test that reads a page's own frame rests
 * the pointer on the page first, as a person would.
 */

/**
 * Rests the pointer on the page under `key` and waits until its own frame is
 * shown. `scope` is where the canvas is, if not `page` itself (a frame).
 */
export async function reachPage(page, key, scope = page) {
  // The viewer adds the page's own suffix to its key: `plan.html|...`.
  const box = scope.locator(
    `[data-page-key="${key}"], [data-page-key^="${key}|"]`,
  );
  const at = await box.boundingBox({ timeout: 40_000 });
  // From beside it to near its top left, clear of its toolbar.
  await page.mouse.move(at.x - 2, at.y - 2);
  await page.mouse.move(at.x + 12, at.y + 12);
  await scope
    .locator(
      `[data-page-key="${key}"][data-revealed="true"], [data-page-key^="${key}|"][data-revealed="true"]`,
    )
    .waitFor({ timeout: 40_000 });
}
