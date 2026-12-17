// Notes outside meetings (#1081): the fake backend behaves like the core, and the meetings screens
// leave out the tags only notes use.
import { describe, expect, it } from 'vitest';
import type { Memo, MemoPage, SearchHit, TagCount } from '../types';
import { createMockBackend } from '../mock';
import { api } from '../api';
import { meetingTags } from '../tags';

const fresh = () => createMockBackend();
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
    const pub = await b.invoke<Memo[]>('list_memos', { filter: { publicOnly: true } });
    expect(pub.every((m) => !m.confidential)).toBe(true);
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
    await b.invoke('delete_project', { id: 1, deleteMeetings: false });
    expect(events).toBe(2);
    expect((await b.invoke<Memo>('get_memo', { id: m.id })).project_id).toBeNull();
    // Still listed, but never as public.
    const pub = await b.invoke<Memo[]>('list_memos', { filter: { publicOnly: true } });
    expect(pub.some((x) => x.id === m.id)).toBe(false);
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

  it('api.updateMemo: null removes the project, other patches leave it', async () => {
    const m = await api.createMemo({ title: 'Plan', projectId: 1 });
    expect((await api.updateMemo(m.id, { title: 'x' })).project_id).toBe(1);
    expect((await api.updateMemo(m.id, { projectId: null })).project_id).toBeNull();
  });
});
