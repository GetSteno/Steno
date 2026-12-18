// Notes outside meetings (#1081): the fake backend behaves like the core, and the meetings screens
// leave out the tags only notes use.
import { describe, expect, it } from 'vitest';
import type { Memo, MemoPage, MemosChanged, SearchHit, Settings, TagCount } from '../types';
import { createMockBackend } from '../mock';
import { api } from '../api';
import { meetingTags } from '../tags';

const fresh = () => createMockBackend();
/** The test helpers of the last backend created (`window.__stenoMock`). */
type Helpers = {
  seedMemos(n: number, opts?: { bigBytes?: number; bigSingleLine?: boolean }): { bigId: number | null };
  resetCounts(): void;
  responseBytes(): number;
  callCount(cmd: string): number;
};
const helpers = () => (window as unknown as { __stenoMock: Helpers }).__stenoMock;
const refuses = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return String(e);
  }
  throw new Error('expected a refusal');
};

describe('mock memos', () => {
  it('seeds four made-up notes: in a project, tagged, confidential, one dated today', async () => {
    const b = fresh();
    const all = await b.invoke<Memo[]>('list_memos');
    expect(all).toHaveLength(4);
    expect(all.some((m) => m.project_id !== null)).toBe(true);
    expect(all.some((m) => m.tags.includes('idée'))).toBe(true);
    expect(all.some((m) => m.confidential)).toBe(true);
  });

  it('pages summaries without bodies, as the core: keyset pages, ranked search, refused createdFrom', async () => {
    const b = fresh();
    await b.invoke('create_memo', { title: 'Suivi', body: '\n  Voir [Budget](steno:meeting/m1) mardi\nRelire' });
    const all = await b.invoke<Memo[]>('list_memos');
    const first = await b.invoke<MemoPage>('list_memo_summaries', { filter: { limit: 2 } });
    expect(first.memos).toHaveLength(2);
    expect(first.total).toBe(all.length);
    expect(first.memos.every((m) => !('body' in m))).toBe(true);
    const suivi = (await b.invoke<MemoPage>('list_memo_summaries')).memos.find((m) => m.title === 'Suivi');
    expect([suivi?.first_line, suivi?.excerpt]).toEqual(['Voir Budget mardi', 'Relire']);
    const ids: number[] = [];
    let page = first;
    for (;;) {
      ids.push(...page.memos.map((m) => m.id));
      if (!page.next) break;
      page = await b.invoke<MemoPage>('list_memo_summaries', { filter: { limit: 2, after: page.next } });
    }
    expect(ids).toEqual(all.map((m) => m.id));
    const ranked = await b.invoke<MemoPage>('list_memo_summaries', { filter: { query: 'budget', ranked: true } });
    expect(ranked.next).toBeNull();
    expect(await refuses(b.invoke('list_memo_summaries', { filter: { createdFrom: 'hier' } }))).toMatch(/createdFrom/);
  });

  it('refuses an empty note and an unknown id with the core messages, and emits on writes', async () => {
    const b = fresh();
    let events = 0;
    await b.listen('steno://memos', () => events++);
    expect(await refuses(b.invoke('create_memo', { title: '  ', body: ' \n' }))).toMatch(/note est vide/i);
    expect(await refuses(b.invoke('get_memo', { id: 999 }))).toMatch(/note introuvable/i);
    expect(await refuses(b.invoke('delete_memo', { id: 999 }))).toMatch(/note introuvable/i);
    expect(events).toBe(0);
    const m = await b.invoke<Memo>('create_memo', { body: 'Une idée' });
    await b.invoke('update_memo', { id: m.id, body: 'Autre texte' });
    await b.invoke('set_memo_tags', { id: m.id, tags: ['Zèbre'] });
    await b.invoke('delete_memo', { id: m.id });
    expect(events).toBe(4);
  });

  it('« Tout supprimer » deletes the notes too, and the notes lists read again', async () => {
    const b = fresh();
    const events: MemosChanged[] = [];
    await b.listen('steno://memos', (e) => events.push(e));
    await b.invoke('delete_all_data');
    expect(events).toEqual([expect.objectContaining({ id: null, memo: null })]);
    expect((await b.invoke<MemoPage>('list_memo_summaries', { filter: { limit: 50 } })).total).toBe(0);
    expect(await b.invoke<TagCount[]>('list_tags')).toEqual([]);
  });

  it('refuses a too long title or text with the core messages', async () => {
    const b = fresh();
    expect(await refuses(b.invoke('create_memo', { title: 'é'.repeat(501) }))).toBe('Titre de la note trop long (plus de 500 caractères).');
    expect(await refuses(b.invoke('create_memo', { body: 'a'.repeat(1_048_577) }))).toBe('Texte de la note trop long (plus de 1048576 octets).');
  });

  it('a no-op update emits nothing; project changes that touch notes emit steno://memos', async () => {
    const b = fresh();
    let events = 0;
    await b.listen('steno://memos', () => events++);
    const m = await b.invoke<Memo>('create_memo', { title: 'Plan', body: 'x', projectId: 1 });
    events = 0;
    await b.invoke('update_memo', { id: m.id, title: 'Plan', body: 'x' });
    expect(events).toBe(0);
    await b.invoke('set_project_settings', { id: 1, settings: { repoIds: null, connectors: null, correlation: null, confidential: true, retentionDays: null } });
    expect(events).toBe(1);
    expect((await b.invoke<Memo>('get_memo', { id: m.id })).confidential).toBe(true);
    // Saved again: no note changed, no event.
    await b.invoke('set_project_settings', { id: 1, settings: { repoIds: null, connectors: null, correlation: null, confidential: true, retentionDays: null } });
    expect(events).toBe(1);
    await b.invoke('delete_project', { id: 1, deleteMeetings: false });
    expect(events).toBe(2);
    const left = await b.invoke<Memo>('get_memo', { id: m.id });
    // Out of its project, still confidential.
    expect([left.project_id, left.confidential]).toEqual([null, true]);
  });

  it('keeps the project when absent and removes it with null', async () => {
    const b = fresh();
    const m = await b.invoke<Memo>('create_memo', { title: 'Plan', projectId: 1 });
    expect(m.project_id).toBe(1);
    expect((await b.invoke<Memo>('update_memo', { id: m.id, body: 'x' })).project_id).toBe(1);
    expect((await b.invoke<Memo>('update_memo', { id: m.id, projectId: null })).project_id).toBeNull();
  });

  it('a confidential project makes the note confidential and keeps it so', async () => {
    const b = fresh();
    await b.invoke('set_project_settings', { id: 2, settings: { repoIds: null, connectors: null, correlation: null, confidential: true, retentionDays: null } });
    const m = await b.invoke<Memo>('create_memo', { title: 'Plan', projectId: 1 });
    expect(m.confidential).toBe(false);
    expect((await b.invoke<Memo>('update_memo', { id: m.id, projectId: 2 })).confidential).toBe(true);
    expect(await refuses(b.invoke('update_memo', { id: m.id, confidential: false }))).toMatch(/projet de cette note est confidentiel/i);
  });

  it('finds notes in the search and counts their tags', async () => {
    const b = fresh();
    const hits = await b.invoke<SearchHit[]>('search', { query: 'atelier' });
    const hit = hits.find((h) => h.kind === 'memo');
    expect(hit).toMatchObject({ meeting_id: '', kind: 'memo' });
    expect(typeof hit?.memo_id).toBe('number');
    const m = await b.invoke<Memo>('create_memo', { body: 'seul' });
    await b.invoke('set_memo_tags', { id: m.id, tags: ['seulement-notes'] });
    const tags = await b.invoke<TagCount[]>('list_tags');
    expect(tags.find((x) => x.tag === 'seulement-notes')).toMatchObject({ meetings: 0, memos: 1 });
    expect(meetingTags(tags).some((x) => x.tag === 'seulement-notes')).toBe(false);
  });

  it('exports Markdown: title heading, project and tags line, blank line, body', async () => {
    const b = fresh();
    const m = await b.invoke<Memo>('create_memo', { title: 'Plan', body: 'Un\nDeux', projectId: 1 });
    await b.invoke('set_memo_tags', { id: m.id, tags: ['idée'] });
    const md = await b.invoke<string>('export_memo', { id: m.id });
    expect(md).toMatch(/^# Plan\n\nProjet : .+ · #idée\n\nUn\nDeux\n$/);
  });

  it('exports as the core does in either language: the first line read as plain text, else the date as written', async () => {
    const b = fresh();
    const bare = await b.invoke<Memo>('create_memo', { body: '\n**Appeler** Inès', projectId: 1 });
    expect(await b.invoke<string>('export_memo', { id: bare.id })).toMatch(/^# Appeler Inès\n\nProjet : /);
    const empty = await b.invoke<Memo>('create_memo', { title: 'x' });
    await b.invoke('update_memo', { id: empty.id, title: '' });
    const [, y, mo, d, h, mi] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(empty.created_at)!;
    expect(await b.invoke<string>('export_memo', { id: empty.id })).toBe(`# Note du ${d}/${mo}/${y} ${h}:${mi}\n\n`);
    const settings = await b.invoke<Settings>('get_settings');
    await b.invoke('save_settings', { settings: { ...settings, profile: { ...settings.profile, language: 'en' } } });
    expect(await b.invoke<string>('export_memo', { id: empty.id })).toBe(`# Note of ${y}-${mo}-${d} ${h}:${mi}\n\n`);
    expect(await b.invoke<string>('export_memo', { id: bare.id })).toMatch(/^# Appeler Inès\n\nProject: /);
  });

  it('seedMemos adds the notes in one event and responseBytes counts answers', async () => {
    const b = fresh();
    const mock = helpers();
    const before = (await b.invoke<MemoPage>('list_memo_summaries', { filter: { limit: 50 } })).total;
    const events: MemosChanged[] = [];
    await b.listen('steno://memos', (e) => events.push(e));
    const { bigId } = mock.seedMemos(100, { bigBytes: 1_048_576 });
    expect((await b.invoke<MemoPage>('list_memo_summaries', { filter: { limit: 50 } })).total).toBe(before + 101);
    expect(events).toEqual([{ id: null, change: 'meta', memo: null, write_id: null, links_changed: false }]);
    // The big note is exactly that size in bytes, the most recent, and on many lines.
    const big = await b.invoke<Memo>('get_memo', { id: bigId });
    expect(new TextEncoder().encode(big.body).length).toBe(1_048_576);
    expect(big.body.split('\n').length).toBeGreaterThan(1_000);
    expect((await b.invoke<MemoPage>('list_memo_summaries', { filter: { limit: 1 } })).memos[0].id).toBe(bigId);
    // The others: about 4 KB, three references each, some untitled, some in a project.
    const all = await b.invoke<Memo[]>('list_memos');
    const seeded = all.filter((m) => m.id !== bigId && m.id > 4);
    expect(seeded).toHaveLength(100);
    expect(seeded.every((m) => m.body.length > 3_500 && m.body.length < 4_500)).toBe(true);
    expect(seeded.every((m) => (m.body.match(/\]\(steno:/g) ?? []).length === 3)).toBe(true);
    expect(seeded.filter((m) => !m.title)).toHaveLength(20);
    expect(seeded.filter((m) => m.project_id !== null)).toHaveLength(30);
    expect(seeded.some((m) => m.confidential)).toBe(false);

    mock.resetCounts();
    expect(mock.responseBytes()).toBe(0);
    expect(mock.callCount('list_memo_summaries')).toBe(0);
    await b.invoke('list_memo_summaries', { filter: { limit: 50 } });
    expect(mock.callCount('list_memo_summaries')).toBe(1);
    expect(mock.responseBytes()).toBeGreaterThan(0);
    expect(mock.responseBytes()).toBeLessThan(100_000);
  });

  it('seedMemos can make the big note a single line, and without it adds no big note', async () => {
    fresh();
    const mock = helpers();
    expect(mock.seedMemos(3)).toEqual({ bigId: null });
    const b = fresh();
    const { bigId } = helpers().seedMemos(0, { bigBytes: 200_000, bigSingleLine: true });
    const big = await b.invoke<Memo>('get_memo', { id: bigId });
    expect(big.body).not.toContain('\n');
    expect(new TextEncoder().encode(big.body).length).toBe(200_000);
  });

  it('api.updateMemo: null removes the project, other patches leave it', async () => {
    const m = await api.createMemo({ title: 'Plan', projectId: 1 });
    expect((await api.updateMemo(m.id, { title: 'x' })).project_id).toBe(1);
    expect((await api.updateMemo(m.id, { projectId: null })).project_id).toBeNull();
  });
});
