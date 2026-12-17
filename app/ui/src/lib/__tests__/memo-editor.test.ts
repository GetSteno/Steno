import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { slashSource } from '../editor/slashMenu';
import type { Memo } from '../types';
import { router } from '../router.svelte';
import { projects } from '../projects.svelte';
import { dialogs, toasts } from '../ui.svelte';
import { noteHost } from '../editor/noteHost';
import type { LinkRef, ResolvedLink } from '../types';
import MemoEditor from '../../routes/notes/MemoEditor.svelte';
import Notes from '../../routes/Notes.svelte';

// The note editor (#1081): saved while typing, never reverted by a reload, never left empty.

const mocks = vi.hoisted(() => ({
  getMemo: vi.fn(),
  createMemo: vi.fn(),
  updateMemo: vi.fn(),
  deleteMemo: vi.fn(),
  setMemoTags: vi.fn(),
  resolveLinks: vi.fn(),
  findLinkTargets: vi.fn(),
  exportMemo: vi.fn(),
  listMemos: vi.fn(),
  listTags: vi.fn(),
  handlers: new Map<string, Set<(p: unknown) => void>>(),
}));
vi.mock('../api', () => ({
  isTauri: false,
  api: new Proxy({}, { get: (_, k: string) => (k in mocks && k !== 'handlers' ? mocks[k as 'getMemo'] : async () => null) }),
  onEvent: (name: string, f: (p: unknown) => void) => {
    const set = mocks.handlers.get(name) ?? new Set();
    set.add(f);
    mocks.handlers.set(name, set);
    return () => set.delete(f);
  },
  onResync: () => () => {},
}));

const memo = (extra: Partial<Memo> = {}): Memo => ({
  id: 1, title: 'Atelier du jeudi', body: 'Un atelier court.', project_id: null, confidential: false, source: 'typed', tags: [],
  created_at: '2026-12-10T11:00:00+01:00', updated_at: '2026-12-10T11:20:00+01:00', ...extra,
});

const resolved = (r: LinkRef, extra: Partial<ResolvedLink> = {}): ResolvedLink => ({
  kind: r.kind, target: r.target, status: 'found', title: 'Point budget Cygne', date: null, meeting_id: null,
  segment_id: null, person_key: null, confidential: false, ...extra,
});
const toastTexts = () => toasts.list.map((x) => x.text);

let components: ReturnType<typeof mount>[] = [];
let target: HTMLElement;
let stored: Memo;

async function settle(ms = 0) {
  if (ms) await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
  }
  await tick();
}
const titleField = () => target.querySelector<HTMLInputElement>('input[data-memo-title]')!;
/** The body's editable element (CodeMirror's content DOM). */
const bodyField = () => target.querySelector<HTMLElement>('[data-memo-body]')!;
const bodyView = () => EditorView.findFromDOM(bodyField())!;
const bodyText = () => bodyView().state.doc.toString();
function typeIn(el: HTMLInputElement, text: string) {
  el.focus();
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
/** Types in the body: focused, then its whole text replaced as a user edit. */
function typeInBody(text: string) {
  const view = bodyView();
  view.focus();
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: 'input.type' });
  flushSync();
}
function blurBody() {
  bodyField().blur();
  flushSync();
}
/** The window is closed: the app only hides it (the document's `visibilityState` turns `hidden`). */
function hideWindow() {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
/** `steno://memos` as when several notes changed at once: every listener reads again. */
const emit = (name: string) => {
  for (const f of mocks.handlers.get(name) ?? []) f(name === 'steno://memos' ? { id: null, change: 'meta', memo: null } : null);
};
async function edit(id: number | null, oncreated?: (id: number) => void) {
  const c = mount(MemoEditor, { target, props: { id, oncreated } });
  components.push(c);
  await settle();
  return c;
}
async function leave(c: ReturnType<typeof mount>) {
  components = components.filter((x) => x !== c);
  await unmount(c);
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  target = document.createElement('div');
  document.body.appendChild(target);
  mocks.handlers.clear();
  stored = memo();
  mocks.getMemo.mockReset().mockImplementation(async () => ({ ...stored, tags: [...stored.tags] }));
  mocks.createMemo.mockReset().mockImplementation(async (input: { title?: string; body?: string }) => {
    stored = memo({ id: 7, title: input.title ?? '', body: input.body ?? '' });
    return { ...stored };
  });
  mocks.updateMemo.mockReset().mockImplementation(async (_id: number, patch: Partial<Memo> & { projectId?: number | null }) => {
    const { projectId, ...rest } = patch;
    stored = { ...stored, ...rest, ...(projectId !== undefined ? { project_id: projectId } : {}) };
    return { ...stored };
  });
  mocks.deleteMemo.mockReset().mockResolvedValue(null);
  mocks.setMemoTags.mockReset().mockImplementation(async (_id: number, tags: string[]) => tags);
  mocks.exportMemo.mockReset().mockResolvedValue('# Atelier du jeudi\n');
  mocks.resolveLinks.mockReset().mockImplementation(async (links: LinkRef[]) => links.map((r) => resolved(r)));
  mocks.findLinkTargets.mockReset().mockResolvedValue([]);
  toasts.list = [];
  mocks.listMemos.mockReset().mockResolvedValue([]);
  mocks.listTags.mockReset().mockResolvedValue([]);
  projects.list = [
    { id: 1, name: 'CYGNE', archived: false, confidential: false },
    { id: 2, name: 'Brindille', archived: false, confidential: true },
  ] as never;
  projects.loaded = true;
  dialogs.current = null;
});
afterEach(async () => {
  // Restores the document's own `visibilityState` (the window-close tests hide it).
  delete (document as unknown as Record<string, unknown>).visibilityState;
  for (const c of components) await unmount(c);
  components = [];
  target.remove();
  vi.useRealTimers();
});

describe('Note editor', () => {
  it('a reload while typing does not revert the text', async () => {
    await edit(1);
    expect(bodyText()).toBe('Un atelier court.');
    typeInBody('Un atelier court pour présenter la page');
    // The core still has the older text (a reload caused by another write, or by an earlier save).
    emit('steno://memos');
    await settle();
    expect(bodyText()).toBe('Un atelier court pour présenter la page');
    // Nor does a reload bringing a text changed elsewhere, focused or not: the user's text wins.
    stored = { ...stored, body: 'Changé ailleurs' };
    emit('steno://memos');
    await settle();
    expect(bodyText()).toBe('Un atelier court pour présenter la page');
    // Left, with a save that fails: the text is still unsaved, and still not reverted.
    mocks.updateMemo.mockRejectedValueOnce('Base de données indisponible.');
    blurBody();
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledTimes(1);
    emit('steno://memos');
    await settle();
    expect(bodyText()).toBe('Un atelier court pour présenter la page');
    typeInBody('Un atelier court pour présenter la page');
    await settle(400);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(1, expect.objectContaining({ body: 'Un atelier court pour présenter la page' }));
    // The reload that the save itself causes does not revert it either.
    emit('steno://memos');
    await settle();
    expect(bodyText()).toBe('Un atelier court pour présenter la page');
  });

  it('a reload refreshes a field the user is not editing', async () => {
    await edit(1);
    stored = { ...stored, title: 'Atelier du vendredi', project_id: 1 };
    emit('steno://memos');
    await settle();
    expect(titleField().value).toBe('Atelier du vendredi');
    expect(target.querySelector<HTMLSelectElement>('select[data-memo-project]')!.value).toBe('1');
    // The body too, when it is not focused.
    stored = { ...stored, body: 'Un atelier long.' };
    emit('steno://memos');
    await settle();
    expect(bodyText()).toBe('Un atelier long.');
    await settle(400);
    expect(mocks.updateMemo).not.toHaveBeenCalled();
  });

  it('does not replace the body while it is focused; applies the reload on blur', async () => {
    await edit(1);
    bodyView().focus();
    stored = { ...stored, body: 'Changé ailleurs' };
    emit('steno://memos');
    await settle();
    expect(bodyText()).toBe('Un atelier court.');
    blurBody();
    expect(bodyText()).toBe('Changé ailleurs');
    // The value shown is the stored one: nothing is written back.
    await settle(400);
    expect(mocks.updateMemo).not.toHaveBeenCalled();
  });

  it('saves the body at once when the window is hidden', async () => {
    await edit(1);
    typeInBody('Un atelier court, salle Nova, 10 h');
    hideWindow();
    // No debounce wait: only the queued promises run.
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledWith(1, { body: 'Un atelier court, salle Nova, 10 h' });
  });

  it('a / menu item applied to a note made only of « /ti » never writes it empty nor deletes it', async () => {
    stored = memo({ title: '', body: '' });
    const c = await edit(1);
    typeInBody('/ti');
    await settle(400);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(1, { body: '/ti' });
    const view = bodyView();
    // Every text the editor reports, to see the intermediate empty one.
    const reported: string[] = [];
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((u) => u.docChanged && reported.push(u.state.doc.toString()))) });
    view.dispatch({ selection: { anchor: 3 } });
    const menu = slashSource(new CompletionContext(view.state, 3, true)) as CompletionResult;
    const heading = menu.options[0];
    expect(heading.label).toBe('Titre 1');
    (heading.apply as (v: EditorView, c: unknown, from: number, to: number) => void)(view, heading, menu.from, 3);
    flushSync();
    expect(reported).toEqual(['', '# ']);
    await settle(1000);
    expect(mocks.updateMemo).toHaveBeenCalledTimes(2);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(1, { body: '# ' });
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
    await leave(c);
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
    expect(mocks.updateMemo).toHaveBeenCalledTimes(2);
  });

  it('a reload leaves the focused field alone until it is left', async () => {
    await edit(1);
    titleField().focus();
    stored = { ...stored, title: 'Atelier du vendredi' };
    emit('steno://memos');
    await settle();
    expect(titleField().value).toBe('Atelier du jeudi');
    titleField().blur();
    flushSync();
    expect(titleField().value).toBe('Atelier du vendredi');
    await settle(400);
    expect(mocks.updateMemo).not.toHaveBeenCalled();
  });

  it('leaving within 400 ms still saves', async () => {
    const c = await edit(1);
    typeIn(titleField(), 'Atelier du jeudi matin');
    await leave(c);
    expect(mocks.updateMemo).toHaveBeenCalledWith(1, expect.objectContaining({ title: 'Atelier du jeudi matin' }));
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
  });

  it('closing the window within 400 ms saves the note', async () => {
    await edit(1);
    typeInBody('Un atelier court, salle Nova');
    hideWindow();
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledWith(1, { body: 'Un atelier court, salle Nova' });
  });

  it('closing the window right after typing a new note saves what follows its first character', async () => {
    await edit(null);
    typeInBody('I');
    await settle();
    expect(mocks.createMemo).toHaveBeenCalledWith(expect.objectContaining({ body: 'I' }));
    typeInBody('Idée onboarding');
    hideWindow();
    await settle();
    expect(mocks.createMemo).toHaveBeenCalledTimes(1);
    expect(mocks.updateMemo).toHaveBeenCalledWith(7, { body: 'Idée onboarding' });
  });

  it('a new note is created on the first character and not before', async () => {
    const c = await edit(null);
    await settle(1000);
    await leave(c);
    expect(mocks.createMemo).not.toHaveBeenCalled();
    expect(mocks.updateMemo).not.toHaveBeenCalled();
  });

  it('a new note is created once, and what is typed meanwhile is saved after', async () => {
    let resolve!: () => void;
    mocks.createMemo.mockImplementationOnce(
      (input: { title?: string; body?: string }) =>
        new Promise<Memo>((r) => (resolve = () => r((stored = memo({ id: 7, title: input.title ?? '', body: input.body ?? '' }))))),
    );
    const created = vi.fn();
    await edit(null, created);
    typeInBody('C');
    await settle(400);
    typeInBody('Courses');
    await settle(400);
    typeInBody('Courses vendredi');
    await settle(400);
    expect(mocks.createMemo).toHaveBeenCalledTimes(1);
    expect(mocks.createMemo).toHaveBeenCalledWith(expect.objectContaining({ body: 'C' }));
    resolve();
    await settle();
    expect(created).toHaveBeenCalledWith(7);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(7, expect.objectContaining({ body: 'Courses vendredi' }));
    expect(mocks.createMemo).toHaveBeenCalledTimes(1);
  });

  it('an emptied note is never saved empty and is deleted when left', async () => {
    const c = await edit(1);
    typeIn(titleField(), '');
    typeInBody('  \n');
    await settle(1000);
    expect(mocks.updateMemo).not.toHaveBeenCalled();
    // A reload meanwhile does not bring the old text back.
    emit('steno://memos');
    await settle();
    expect(titleField().value).toBe('');
    await leave(c);
    expect(mocks.updateMemo).not.toHaveBeenCalled();
    expect(mocks.deleteMemo).toHaveBeenCalledWith(1);
  });

  it('a note only looked at is not deleted, even without text', async () => {
    stored = memo({ title: '', body: '' });
    const c = await edit(1);
    await leave(c);
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
  });

  it('a confidential project locks the toggle', async () => {
    stored = memo({ project_id: 2, confidential: true });
    await edit(1);
    const toggle = target.querySelector<HTMLInputElement>('input[data-memo-confidential]')!;
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(true);
    expect(target.textContent).toContain('Le projet de cette note est confidentiel.');
  });

  it('delete asks first', async () => {
    router.route = { path: '/notes/1', parts: ['notes', '1'], query: {} };
    await edit(1);
    target.querySelector<HTMLButtonElement>('button[aria-label="Actions sur la note"]')!.click();
    await settle();
    const del = [...target.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('Supprimer'))!;
    del.click();
    await settle();
    expect(dialogs.current?.title).toBe('Supprimer cette note ?');
    expect(mocks.deleteMemo).not.toHaveBeenCalled();
    dialogs.current!.resolve(true);
    await settle();
    expect(mocks.deleteMemo).toHaveBeenCalledWith(1);
    expect(router.route.path).toBe('/notes');
  });
});

describe('Note routes', () => {
  it('switching to another note at once saves the one left, then opens the other', async () => {
    const others: Record<number, Memo> = { 2: memo({ id: 2, title: 'Courses vendredi', body: 'Pain' }) };
    mocks.getMemo.mockImplementation(async (id: number) => ({ ...(others[id] ?? stored) }));
    router.route = { path: '/notes/1', parts: ['notes', '1'], query: {} };
    components.push(mount(Notes, { target }));
    await settle();
    typeInBody('Un atelier court, jeudi 10 h');
    router.route = { path: '/notes/2', parts: ['notes', '2'], query: {} };
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledWith(1, { body: 'Un atelier court, jeudi 10 h' });
    expect(titleField().value).toBe('Courses vendredi');
    expect(bodyText()).toBe('Pain');
  });

  it('keeps the field, its focus and its text when /notes/new becomes /notes/<id>', async () => {
    router.route = { path: '/notes/new', parts: ['notes', 'new'], query: {} };
    components.push(mount(Notes, { target }));
    await settle();
    const field = bodyField();
    typeInBody('Idée');
    await settle(400);
    typeInBody('Idée onboarding');
    await settle();
    expect(router.route.path).toBe('/notes/7');
    expect(bodyField()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(bodyText()).toBe('Idée onboarding');
    await settle(400);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(7, expect.objectContaining({ body: 'Idée onboarding' }));
  });

  it('says why a note is confidential', async () => {
    mocks.resolveLinks.mockImplementation(async (links: LinkRef[]) =>
      links.map((r) => resolved(r, { title: 'Point budget Cygne', confidential: r.target === 'm9' })));
    stored = memo({ confidential: true, body: 'Voir [Revue secrète](steno:meeting/m9) et [Atelier](steno:meeting/m2).' });
    await edit(1);
    await settle(400);
    const reason = target.querySelector('#memo-conf-cites');
    expect(reason?.textContent).toBe('Confidentielle : cite « Revue secrète »');
    expect(target.querySelector('input[data-memo-confidential]')!.getAttribute('aria-describedby')).toBe('memo-conf-cites');
  });

  it('shows the refusal when made public with a confidential reference left', async () => {
    mocks.resolveLinks.mockImplementation(async (links: LinkRef[]) => links.map((r) => resolved(r, { confidential: true })));
    stored = memo({ confidential: true, body: 'Voir [Revue secrète](steno:meeting/m9).' });
    await edit(1);
    const refusal = 'cette note cite du contenu confidentiel : « Revue secrète »';
    mocks.updateMemo.mockRejectedValueOnce(refusal);
    const toggle = target.querySelector<HTMLInputElement>('input[data-memo-confidential]')!;
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(toastTexts()).toContain(refusal);
    expect(toggle.checked).toBe(true);
  });

  it('picking a confidential target in a public note warns', () => {
    let isConfidential = false;
    const host = noteHost({ projectId: () => null, selfId: () => 1, confidential: () => isConfidential, navigate: () => {} });
    const picked = { kind: 'meeting', target: 'm9', title: 'Revue secrète', date: null, confidential: true } as never;
    host.picked(picked);
    expect(toastTexts()).toEqual(['Cette note deviendra confidentielle : elle cite un contenu confidentiel.']);
    toasts.list = [];
    isConfidential = true;
    host.picked(picked);
    expect(toastTexts()).toEqual([]);
  });

  it('creates a note on the fly in the same project and stays', async () => {
    stored = memo({ project_id: 1 });
    router.route = { path: '/notes/1', parts: ['notes', '1'], query: {} };
    mocks.createMemo.mockResolvedValueOnce(memo({ id: 8, title: 'Nouvelle note', project_id: 1 }));
    await edit(1);
    // The editor's host, built from the same state as the page's.
    const host = noteHost({ projectId: () => 1, selfId: () => 1, confidential: () => false, navigate: (r) => (router.route.path = r) });
    expect(await host.createNote('Nouvelle note')).toBe(8);
    expect(mocks.createMemo).toHaveBeenCalledWith({ title: 'Nouvelle note', projectId: 1 });
    expect(router.route.path).toBe('/notes/1');
    // A failure is shown and gives no note.
    mocks.createMemo.mockRejectedValueOnce('Base de données indisponible.');
    expect(await host.createNote('Autre')).toBeNull();
    expect(toastTexts()).toContain('Base de données indisponible.');
    // The note being edited is not offered to itself.
    mocks.findLinkTargets.mockResolvedValueOnce([
      { kind: 'note', target: '1', title: 'Atelier du jeudi' },
      { kind: 'note', target: '2', title: 'Courses vendredi' },
    ]);
    expect((await host.find('a', ['note'])).map((x) => x.target)).toEqual(['2']);
    expect(mocks.findLinkTargets).toHaveBeenCalledWith({ query: 'a', kinds: ['note'], projectId: 1, limit: 20 });
  });

  it('updates stale titles in one undoable change, people aside', async () => {
    stored = memo({ body: '[Ancien](steno:meeting/m1) [Inès](steno:person/ines)' });
    mocks.resolveLinks.mockImplementation(async (links: LinkRef[]) => links.map((r) => resolved(r)));
    await edit(1);
    target.querySelector<HTMLButtonElement>('button[aria-label="Actions sur la note"]')!.click();
    await settle();
    const item = [...target.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('Mettre à jour les titres'))!;
    item.click();
    await settle();
    expect(bodyText()).toBe('[Point budget Cygne](steno:meeting/m1) [Inès](steno:person/ines)');
    expect(toastTexts()).toContain('Titres mis à jour : 1');
    await settle(400);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(1, expect.objectContaining({ body: bodyText() }));
    undo(bodyView());
    expect(bodyText()).toBe('[Ancien](steno:meeting/m1) [Inès](steno:person/ines)');
  });
});
