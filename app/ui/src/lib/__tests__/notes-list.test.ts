import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import type { Memo, MemoFilter, MemoPage, MemoSummary } from '../types';
import { router } from '../router.svelte';
import { projects } from '../projects.svelte';
import { seedMemos } from '../mock-data';
import { referenceText } from '../references';
import Notes from '../../routes/Notes.svelte';

// The Notes screen: the list (most recently updated first, lock, project chip), its filters and
// search, the routes, and the reload on `steno://memos`, coalesced.

const mocks = vi.hoisted(() => ({
  listMemos: vi.fn(),
  listMemoSummaries: vi.fn(),
  listTags: vi.fn(),
  getMemo: vi.fn(),
  handlers: new Map<string, Set<(p: unknown) => void>>(),
}));
vi.mock('../api', () => ({
  isTauri: false,
  api: new Proxy({}, { get: (_, k: string) => (k in mocks ? mocks[k as keyof typeof mocks] : async () => null) }),
  onEvent: (name: string, f: (p: unknown) => void) => {
    const set = mocks.handlers.get(name) ?? new Set();
    set.add(f);
    mocks.handlers.set(name, set);
    return () => set.delete(f);
  },
  onResync: () => () => {},
}));

/** A note without its body, as `list_memo_summaries` gives it (references read as their labels). */
function summary({ body, ...m }: Memo): MemoSummary {
  const [first_line = '', excerpt = ''] = body.split('\n').map((l) => referenceText(l).trim()).filter(Boolean);
  return { ...m, first_line, excerpt };
}

let components: ReturnType<typeof mount>[] = [];
let target: HTMLElement;
async function settle(ms = 0) {
  if (ms) await new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    flushSync();
  }
  await tick();
}
const titles = () => [...target.querySelectorAll('.mlist a.mitem .title')].map((e) => e.textContent?.trim());
const choose = (select: HTMLSelectElement, value: string) => {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};
async function open(path = '/notes') {
  const parts = path.split('/').filter(Boolean);
  router.route = { path, parts, query: {} };
  components.push(mount(Notes, { target }));
  await settle();
}

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  mocks.handlers.clear();
  mocks.listMemos.mockReset();
  mocks.listMemoSummaries.mockReset();
  mocks.listMemoSummaries.mockImplementation(async (f: MemoFilter = {}): Promise<MemoPage> => {
    const memos = seedMemos()
      .filter((m) => f.projectId === undefined || m.project_id === f.projectId)
      .filter((m) => !f.noProject || m.project_id === null)
      .filter((m) => !f.tag || m.tags.includes(f.tag))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map(summary);
    return { memos, next: null, total: memos.length };
  });
  mocks.getMemo.mockReset();
  mocks.getMemo.mockImplementation(async (id: number) => seedMemos().find((m) => m.id === id));
  mocks.listTags.mockResolvedValue([
    { tag: 'budget', meetings: 3, memos: 0 },
    { tag: 'idée', meetings: 0, memos: 1 },
  ]);
  projects.list = [
    { id: 1, name: 'CYGNE', archived: false },
    { id: 2, name: 'Brindille', archived: false },
  ] as never;
  projects.loaded = true;
});
afterEach(async () => {
  for (const c of components) await unmount(c);
  components = [];
  target.remove();
});

describe('Notes list', () => {
  it('lists the notes, most recently updated first, with the lock and the project chip', async () => {
    await open();
    expect(titles()).toEqual(['Idées pour la reprise sur erreur', 'Préparer mon point individuel', 'Pistes pour la réservation de salles', 'Atelier du jeudi']);
    const rows = [...target.querySelectorAll('.mlist a.mitem')];
    expect(rows[0].querySelector('[title="Confidentielle"]')).toBeNull();
    expect(rows[1].querySelector('[title="Confidentielle"]')).not.toBeNull();
    expect(rows[2].querySelector('[title="Confidentielle"]')).toBeNull();
    expect(rows[2].querySelector('.pill.proj')?.textContent).toContain('CYGNE');
    expect(rows[3].querySelector('.pill.tag')?.textContent).toContain('idée');
    expect(rows[3].getAttribute('href')).toBe('#/notes/2');
  });

  it('offers only the tags used on notes, and filters by tag and by project', async () => {
    await open();
    const tag = target.querySelector<HTMLSelectElement>('select[aria-label="Étiquette"]')!;
    expect([...tag.options].map((o) => o.value)).toEqual(['', 'idée']);
    choose(tag, 'idée');
    await settle();
    expect(mocks.listMemoSummaries).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'idée', limit: 50, ranked: false }));
    expect(titles()).toEqual(['Atelier du jeudi']);
    choose(tag, '');
    const project = target.querySelector<HTMLSelectElement>('select[aria-label="Projet"]')!;
    choose(project, '1');
    await settle();
    expect(mocks.listMemoSummaries).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 1 }));
    expect(titles()).toEqual(['Pistes pour la réservation de salles']);
  });

  it('searches the notes through list_memo_summaries, best match first', async () => {
    await open();
    expect(mocks.listMemoSummaries).toHaveBeenLastCalledWith({ limit: 50, ranked: false });
    const field = target.querySelector<HTMLInputElement>('input[type="search"]')!;
    field.value = 'atelier';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(300);
    expect(mocks.listMemoSummaries).toHaveBeenLastCalledWith({ query: 'atelier', limit: 50, ranked: true });
  });

  it('shows the first line under a titled note, from its summary', async () => {
    await open();
    const row = [...target.querySelectorAll('.mlist a.mitem')].find((a) => a.getAttribute('href') === '#/notes/4')!;
    expect(row.querySelector('.snippet')?.textContent).toBe('Voir Daily CYGNE pour le contexte.');
  });

  it('never reads full notes for the list', async () => {
    await open();
    choose(target.querySelector<HTMLSelectElement>('select[aria-label="Projet"]')!, '1');
    await settle();
    for (let i = 0; i < 3; i++) for (const f of mocks.handlers.get('steno://memos') ?? []) f(null);
    await settle(450);
    expect(mocks.listMemoSummaries).toHaveBeenCalled();
    expect(mocks.listMemos).not.toHaveBeenCalled();
  });

  it('New note goes to /notes/new', async () => {
    await open();
    const link = [...target.querySelectorAll('a')].find((e) => e.textContent?.includes('Nouvelle note'));
    expect(link?.getAttribute('href')).toBe('#/notes/new');
    await open('/notes/new');
    const body = target.querySelector<HTMLElement>('[data-memo-body]')!;
    expect(EditorView.findFromDOM(body)?.state.doc.toString()).toBe('');
  });

  it('shows an empty state on /notes and the editor on /notes/<id>, marking the open note', async () => {
    await open('/notes');
    expect(target.querySelector('.detailpane .empty')).not.toBeNull();
    for (const c of components) await unmount(c);
    components = [];
    await open('/notes/2');
    expect(target.querySelector('a.mitem.sel')?.getAttribute('href')).toBe('#/notes/2');
    expect(target.querySelector('.detailpane .empty')).toBeNull();
    expect(target.querySelector<HTMLInputElement>('input[data-memo-title]')?.value).toBe('Atelier du jeudi');
  });

  it('reloads once for a burst of steno://memos events', async () => {
    await open();
    const calls = mocks.listMemoSummaries.mock.calls.length;
    for (let i = 0; i < 3; i++) for (const f of mocks.handlers.get('steno://memos') ?? []) f(null);
    await settle(450);
    expect(mocks.listMemoSummaries.mock.calls.length).toBe(calls + 1);
  });
});
