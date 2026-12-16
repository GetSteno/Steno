// Speaking time per speaker (issue #1031), against the fake backend (mock.ts): shown above the
// transcript, the shares add up to 100 %, a renamed speaker keeps its share, a deleted sentence
// changes the figures.
import { expect, test, type Locator } from '@playwright/test';

async function shares(section: Locator): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const li of await section.getByRole('listitem').all()) {
    const name = (await li.locator('.name').innerText()).trim();
    out[name] = Number((await li.locator('.pct').innerText()).replace(/\D+/g, ''));
  }
  return out;
}

test('speaking time follows a renamed speaker and a deleted sentence', async ({ page }) => {
  await page.goto('/#/meetings/daily-cygne?tab=transcript');
  const main = page.locator('main');
  const section = main.getByRole('region', { name: /Temps de parole/ });
  await expect(section).toBeVisible();
  await expect(section.getByRole('list')).toBeVisible();
  await expect(section).toContainText('sans les apartés');

  const before = await shares(section);
  // `Eux-1` is named « Marie » in the fake backend.
  expect(Object.keys(before).sort()).toEqual(['Intervenant 2', 'Marie', 'Moi']);
  expect(Object.values(before).reduce((a, b) => a + b, 0)).toBe(100);

  // Renamed: same share under the new name.
  await main.locator('#sp-btn-bar-Eux-1').click();
  await main.locator('#sp-edit').fill('Ysaline Vardec');
  await page.keyboard.press('Enter');
  await expect(section.getByRole('listitem').filter({ hasText: 'Ysaline Vardec' })).toBeVisible();
  const renamed = await shares(section);
  expect(renamed['Ysaline Vardec']).toBe(before['Marie']);
  expect(renamed['Marie']).toBeUndefined();

  // A sentence deleted: the figures change at once.
  const sentence = main.locator('li.seg', { hasText: 'Dernier point : la mise en production' });
  await sentence.hover();
  await sentence.getByRole('button', { name: 'Supprimer cette phrase' }).click();
  await expect.poll(async () => (await shares(section))['Ysaline Vardec']).toBeLessThan(before['Marie']);
  expect(Object.values(await shares(section)).reduce((a, b) => a + b, 0)).toBe(100);
});
