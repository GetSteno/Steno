// Text zoomed to 200 % with real scrollbars, as in the app: Playwright's Chromium hides them by
// default (`--hide-scrollbars`), which hides layout bugs a 10 px scrollbar causes in narrow columns.
// Its own file: a launch option forces a new worker, which `test.use` only allows at the top level.
import { expect, test } from '@playwright/test';

test.use({
  launchOptions: [
    async ({ launchOptions }, use) => use({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] }),
    { scope: 'worker' },
  ],
});

test('short zoomed window: the rail scrolls its sections without a sideways scrollbar', async ({ page }) => {
  // A 1200 × 780 window at 200 %.
  await page.setViewportSize({ width: 600, height: 390 });
  await page.goto('/#/meetings');
  await expect(page.getByRole('button', { name: 'Afficher la barre latérale' })).toBeVisible();
  // The call offer and the update badge appear once loaded and shorten the list: wait for them.
  await expect(page.locator('#sidebar a.live-card.offer')).toBeVisible();
  await expect(page.locator('#sidebar .upd')).toBeVisible();
  const list = page.locator('#sidebar .nav');
  // The sections do not fit: the list scrolls vertically…
  await expect.poll(() => list.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  // …and never sideways.
  expect(await list.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  // The last section can still be scrolled to.
  const settings = page.getByRole('navigation', { name: 'Navigation principale' }).getByRole('link', { name: 'Réglages', exact: true });
  await settings.scrollIntoViewIfNeeded();
  await expect(settings).toBeInViewport();
});
