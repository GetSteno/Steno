import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memo } from '../types';
import { router } from '../router.svelte';
import { projects } from '../projects.svelte';
import { dialogs } from '../ui.svelte';
import MemoEditor from '../../routes/notes/MemoEditor.svelte';
import Notes from '../../routes/Notes.svelte';

// The note editor (#1081): saved while typing, never reverted by a reload, never left empty.

const mocks = vi.hoisted(() => ({
  getMemo: vi.fn(),
  createMemo: vi.fn(),
  updateMemo: vi.fn(),
  deleteMemo: vi.fn(),
  setMemoTags: vi.fn(),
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
const bodyField = () => target.querySelector<HTMLTextAreaElement>('textarea[data-memo-body]')!;
function typeIn(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  el.focus();
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
/** The window is closed: the app only hides it (the document's `visibilityState` turns `hidden`). */
function hideWindow() {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
const emit = (name: string) => {
  for (const f of mocks.handlers.get(name) ?? []) f(null);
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
  mocks.listMemos.mockReset().mockResolvedValue([]);
  mocks.listTags.mockReset().mockResolvedValue([]);
  projects.list = [
    { id: 1, name: 'ORION', archived: false, confidential: false },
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
    expect(bodyField().value).toBe('Un atelier court.');
    typeIn(bodyField(), 'Un atelier court pour présenter la page');
    // The core still has the older text (a reload caused by another write, or by an earlier save).
    emit('steno://memos');
    await settle();
    expect(bodyField().value).toBe('Un atelier court pour présenter la page');
    // Nor does a reload bringing a text changed elsewhere, focused or not: the user's text wins.
    stored = { ...stored, body: 'Changé ailleurs' };
    emit('steno://memos');
    await settle();
    expect(bodyField().value).toBe('Un atelier court pour présenter la page');
    // Left, with a save that fails: the text is still unsaved, and still not reverted.
    mocks.updateMemo.mockRejectedValueOnce('Base de données indisponible.');
    bodyField().blur();
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledTimes(1);
    emit('steno://memos');
    await settle();
    expect(bodyField().value).toBe('Un atelier court pour présenter la page');
    typeIn(bodyField(), 'Un atelier court pour présenter la page');
    await settle(400);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(1, expect.objectContaining({ body: 'Un atelier court pour présenter la page' }));
    // The reload that the save itself causes does not revert it either.
    emit('steno://memos');
    await settle();
    expect(bodyField().value).toBe('Un atelier court pour présenter la page');
  });

  it('a reload refreshes a field the user is not editing', async () => {
    await edit(1);
    stored = { ...stored, title: 'Atelier du vendredi', project_id: 1 };
    emit('steno://memos');
    await settle();
    expect(titleField().value).toBe('Atelier du vendredi');
    expect(target.querySelector<HTMLSelectElement>('select[data-memo-project]')!.value).toBe('1');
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
    typeIn(bodyField(), 'Un atelier court, salle Nova');
    hideWindow();
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledWith(1, { body: 'Un atelier court, salle Nova' });
  });

  it('closing the window right after typing a new note saves what follows its first character', async () => {
    await edit(null);
    typeIn(bodyField(), 'I');
    await settle();
    expect(mocks.createMemo).toHaveBeenCalledWith(expect.objectContaining({ body: 'I' }));
    typeIn(bodyField(), 'Idée onboarding');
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
    typeIn(bodyField(), 'C');
    await settle(400);
    typeIn(bodyField(), 'Courses');
    await settle(400);
    typeIn(bodyField(), 'Courses vendredi');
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
    typeIn(bodyField(), '  \n');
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
    typeIn(bodyField(), 'Un atelier court, jeudi 10 h');
    router.route = { path: '/notes/2', parts: ['notes', '2'], query: {} };
    await settle();
    expect(mocks.updateMemo).toHaveBeenCalledWith(1, { body: 'Un atelier court, jeudi 10 h' });
    expect(titleField().value).toBe('Courses vendredi');
    expect(bodyField().value).toBe('Pain');
  });

  it('keeps the field, its focus and its text when /notes/new becomes /notes/<id>', async () => {
    router.route = { path: '/notes/new', parts: ['notes', 'new'], query: {} };
    components.push(mount(Notes, { target }));
    await settle();
    const field = bodyField();
    typeIn(field, 'Idée');
    await settle(400);
    typeIn(field, 'Idée onboarding');
    await settle();
    expect(router.route.path).toBe('/notes/7');
    expect(bodyField()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('Idée onboarding');
    await settle(400);
    expect(mocks.updateMemo).toHaveBeenLastCalledWith(7, expect.objectContaining({ body: 'Idée onboarding' }));
  });
});
