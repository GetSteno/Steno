// « Cité dans » (#1094) against the fake backend (mock.ts): a note cited by another lists it, opens
// it, and is not read again while it is typed in; a meeting lists the notes citing it under its
// report; both pages pass an accessibility check.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

type Mock = { createMemo(title: string, body: string): number; callCount(cmd: string): number; resetCounts(): void };

const createMemo = (page: Page, title: string, body: string) =>
  page.evaluate(([t, b]) => (window as unknown as { __stenoMock: Mock }).__stenoMock.createMemo(t, b), [title, body]);
const callCount = (page: Page, cmd: string) => page.evaluate((c) => (window as unknown as { __stenoMock: Mock }).__stenoMock.callCount(c), cmd);

async function noViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations, JSON.stringify(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })), null, 1)).toEqual([]);
}

test('a note cited by another lists it, opens it, and is not read again at each autosave', async ({ page }) => {
  await page.goto('/#/notes');
  await expect(page.locator('main').getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  const plan = await createMemo(page, 'Plan des salles', 'Trois écrans par salle.');
  const citer = await createMemo(page, 'Suivi Cygne', `Premier point\nRevoir le [Plan](steno:note/${plan}) avec Inès`);
  await page.goto(`/#/notes/${plan}`);

  const section = page.locator('[data-backlinks="note"]');
  const toggle = section.getByRole('button', { name: /Cité dans/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toContainText('1');
  const entry = section.getByRole('link', { name: /Suivi Cygne/ });
  await expect(entry).toContainText('Revoir le Plan avec Inès');
  await noViolations(page);

  // Typing in the cited note saves it, and never reads « Cité dans » again.
  await page.evaluate(() => (window as unknown as { __stenoMock: Mock }).__stenoMock.resetCounts());
  const editor = page.locator('main').getByRole('textbox', { name: 'Texte de la note' });
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Et une table.');
  await expect.poll(() => callCount(page, 'update_memo')).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  expect(await callCount(page, 'list_backlinks')).toBe(0);

  // Folded and unfolded by its heading; an entry opens the citing note.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(entry).toHaveCount(0);
  await toggle.click();
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`#/notes/${citer}$`));
});

test('a meeting lists the notes citing it under its report', async ({ page }) => {
  await page.goto('/#/meetings/daily-cygne');
  const section = page.locator('[data-backlinks="meeting"]');
  await expect(section.getByRole('button', { name: /Cité dans/ })).toBeVisible();
  // The seeded note « Idées pour la reprise sur erreur » cites the daily.
  const entry = section.getByRole('link', { name: /Idées pour la reprise sur erreur/ });
  await expect(entry).toContainText('Voir Daily CYGNE pour le contexte.');
  await noViolations(page);
  await entry.click();
  await expect(page).toHaveURL(/#\/notes\/4$/);
});
