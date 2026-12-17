// Notes outside meetings against the real core: typed, saved, still there after a reload, found by
// Search, made confidential. The server is shared with the other specs: the note is deleted at the end.
import { expect, test } from '@playwright/test';
import { go, main } from './helpers';

test('notes: a typed note survives a reload, is found by Search and can be made confidential', async ({ page }) => {
  const invoke = async (cmd: string, data: Record<string, unknown> = {}) => {
    const r = await page.request.post(`/api/invoke/${cmd}`, { data });
    expect(r.ok(), `${cmd}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  await invoke('complete_onboarding');
  let memoId: number | null = null;
  try {
    await go(page, '/notes/new');
    const editor = main(page).getByRole('region', { name: 'Détail de la note' });
    await expect(editor.getByRole('textbox', { name: 'Texte de la note' })).toBeFocused();
    await editor.getByRole('textbox', { name: 'Titre de la note' }).fill('Carnet des lanternes');
    await expect(page).toHaveURL(/#\/notes\/\d+/);
    memoId = Number(/notes\/(\d+)/.exec(page.url())![1]);
    // The body is a CodeMirror editor: click it and type.
    await editor.getByRole('textbox', { name: 'Texte de la note' }).click();
    await page.keyboard.type('Compter les lanternes du phare avant mardi.');
    await expect.poll(async () => (await invoke('get_memo', { id: memoId })).body).toBe('Compter les lanternes du phare avant mardi.');

    // After a reload the note is still there, in the list and in the editor.
    await page.reload();
    await expect(main(page).getByRole('textbox', { name: 'Titre de la note' })).toHaveValue('Carnet des lanternes');
    await expect(main(page).getByRole('textbox', { name: 'Texte de la note' })).toHaveText('Compter les lanternes du phare avant mardi.');
    await expect(main(page).getByRole('region', { name: 'Liste des notes' }).getByRole('link', { name: /Carnet des lanternes/ })).toBeVisible();

    // Search finds it.
    await go(page, '/search');
    await page.getByLabel('Rechercher dans toutes les réunions').fill('lanternes du phare');
    await page.keyboard.press('Enter');
    const hit = page.locator('a.hit', { hasText: 'Carnet des lanternes' });
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(page).toHaveURL(new RegExp(`#/notes/${memoId}`));

    // Confidential.
    const conf = main(page).getByRole('switch', { name: 'Confidentielle' });
    await conf.check();
    await expect.poll(async () => (await invoke('get_memo', { id: memoId })).confidential).toBe(true);
    await page.reload();
    await expect(main(page).getByRole('switch', { name: 'Confidentielle' })).toBeChecked();
  } finally {
    if (memoId !== null) await page.request.post('/api/invoke/delete_memo', { data: { id: memoId } });
  }
});

test('notes: a reference typed with a typo resolves against the real core and exports without addresses', async ({ page }) => {
  const invoke = async (cmd: string, data: Record<string, unknown> = {}) => {
    const r = await page.request.post(`/api/invoke/${cmd}`, { data });
    expect(r.ok(), `${cmd}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  await invoke('complete_onboarding');
  const cited = await invoke('create_memo', { title: 'Carnet des balises' });
  const ids = [cited.id as number];
  try {
    await go(page, '/notes/new');
    const editor = main(page).getByRole('region', { name: 'Détail de la note' });
    const body = editor.getByRole('textbox', { name: 'Texte de la note' });
    await expect(body).toBeFocused();
    await page.keyboard.type('Voir [[balsies');
    await expect(page.getByRole('option', { name: /Carnet des balises/ })).toBeVisible();
    // CodeMirror ignores Enter for 75 ms after the menu opens.
    await page.waitForTimeout(150);
    await page.keyboard.press('Enter');
    // The citing note exists from its first character: clean it up whatever the assertions say.
    await expect(page).toHaveURL(/#\/notes\/\d+/);
    const citing = Number(/notes\/(\d+)/.exec(page.url())![1]);
    ids.push(citing);
    const chip = body.locator('.cm-ref');
    await expect(chip.locator('.cm-ref-title')).toHaveText('Carnet des balises');
    await expect
      .poll(async () => (await invoke('get_memo', { id: citing })).body)
      .toContain(`](steno:note/${cited.id})`);
    const exported = (await invoke('export_memo', { id: citing })) as string;
    expect(exported).toContain('Carnet des balises');
    expect(exported).not.toContain('steno:');
  } finally {
    for (const id of ids) await page.request.post('/api/invoke/delete_memo', { data: { id } });
  }
});

test('the home screen loads against the real core', async ({ page }) => {
  const invoke = async (cmd: string, data: Record<string, unknown> = {}) => {
    const r = await page.request.post(`/api/invoke/${cmd}`, { data });
    expect(r.ok(), `${cmd}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  await invoke('complete_onboarding');
  let memoId: number | null = null;
  try {
    await go(page, '/today');
    await expect(main(page).getByRole('heading', { name: 'Aujourd’hui', level: 1 })).toBeVisible();
    const field = main(page).getByRole('textbox', { name: 'Écrire une note…' });
    await expect(field).toBeVisible();
    await field.fill('Note écrite depuis l’accueil');
    await field.press('Enter');
    await expect(page).toHaveURL(/#\/notes\/\d+/);
    memoId = Number(/notes\/(\d+)/.exec(page.url())![1]);
    await expect(main(page).getByRole('textbox', { name: 'Texte de la note' })).toHaveText('Note écrite depuis l’accueil');
  } finally {
    if (memoId !== null) await page.request.post('/api/invoke/delete_memo', { data: { id: memoId } });
  }
});
