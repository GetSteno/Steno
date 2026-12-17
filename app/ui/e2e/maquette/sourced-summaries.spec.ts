// Sourced summaries (#1099): decisions and actions point at the transcript sentences they come from.
// Daily CYGNE (mock data): the decision comes from sentences 8, 9 and 10, the « reprise sur erreur »
// action from 14, and the « quota » action has no source.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const DECISION = 'Le batch de stations (APP-1251) passe en pagination par 500, avec reprise sur erreur.';
const ACTION = 'Ajouter la reprise sur erreur dans ms-booking';

const detail = (page: Page) => page.getByRole('region', { name: 'Détail de la réunion' });
const panel = (page: Page) => page.locator('#transcript-panel');

/** The meeting page scrolled to its summary, the transcript panel closed. */
async function openReport(page: Page) {
  await page.goto('/#/meetings/daily-cygne?tab=report');
  await expect(detail(page).locator('#report-title')).toBeInViewport();
  await expect(panel(page)).toHaveCount(0);
}

test.describe('sourced summaries', () => {
  test('a decision opens the transcript at its sentences, highlighted', async ({ page }) => {
    await openReport(page);
    await detail(page).getByRole('button', { name: `Voir dans la transcription : ${DECISION}`, exact: true }).click();
    await expect(panel(page)).toBeVisible();
    const sources = detail(page).locator('li.seg.source');
    await expect(sources).toHaveCount(3);
    await expect(sources.first()).toContainText('Sur APP-1251, je propose');
    await expect(sources.first()).toBeFocused();
  });

  test('▶ plays the passage while the audio is kept, and goes away with it', async ({ page }) => {
    await openReport(page);
    const play = detail(page).getByRole('button', { name: `Écouter le passage : ${ACTION}`, exact: true });
    await expect(play).toBeVisible();
    await play.click();
    // Playing does not open the transcript.
    await expect(panel(page)).toHaveCount(0);
    const group = detail(page).getByRole('group', { name: 'Audio de la réunion' });
    await expect(group).toBeVisible();
    // Playback started: the group's play button became « Pause ».
    await expect(group.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

    await page.goto('/#/meetings/daily-cygne?tab=transcript');
    await expect(panel(page)).toBeVisible();
    await panel(page).getByRole('button', { name: 'Fermer la transcription' }).click();
    const player = detail(page).getByRole('group', { name: 'Audio de la réunion' });
    await player.getByRole('button', { name: 'Supprimer l’audio' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Supprimer l’audio' }).click();
    await expect(player).toHaveCount(0);

    await detail(page).locator('#report-title').scrollIntoViewIfNeeded();
    await expect(detail(page).getByRole('button', { name: /^Écouter le passage/ })).toHaveCount(0);
    await expect(detail(page).getByRole('button', { name: `Voir dans la transcription : ${ACTION}`, exact: true })).toBeVisible();
    await expect(detail(page).getByRole('button', { name: `Voir dans la transcription : ${DECISION}`, exact: true })).toBeVisible();
  });

  test('an action without source has no control', async ({ page }) => {
    await openReport(page);
    const row = detail(page).locator('ul.actions li', { hasText: 'Vérifier le quota' });
    await expect(row).toBeVisible();
    await expect(row.getByRole('button', { name: /^(Voir dans la transcription|Écouter le passage)/ })).toHaveCount(0);
  });

  test('Décisions & actions links to the sources', async ({ page }) => {
    await page.goto('/#/actions');
    await page.getByRole('tab', { name: 'Décisions', exact: true }).click();
    await page.getByRole('link', { name: `Voir dans la transcription : ${DECISION}`, exact: true }).click();
    await expect(page).toHaveURL(/#\/meetings\/daily-cygne\?tab=transcript&segment=\d+&sources=\d+,\d+,\d+/);
    await expect(detail(page).locator('li.seg.source')).toHaveCount(3);
  });

  test('the Summary tab with sources passes axe', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openReport(page);
    await expect(detail(page).getByRole('button', { name: `Écouter le passage : ${ACTION}`, exact: true })).toBeVisible();
    await page.addStyleTag({ content: '.shell::before { display: none !important; }' });
    await page.waitForLoadState('networkidle');
    const { violations } = await new AxeBuilder({ page })
      .include('article.report')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
