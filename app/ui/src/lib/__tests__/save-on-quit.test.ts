import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memo, MemoSummary } from '../types';
import { MemoAutosave, type MemoText } from '../memos';

// Quitting the app (#1124): the main window writes what was typed in its open notes at once, then
// tells the app, which waits for that answer before it exits.

const mocks = vi.hoisted(() => ({
  notesSaved: vi.fn(async () => null),
  handlers: new Map<string, (p: unknown) => void>(),
}));
vi.mock('../api', () => ({
  api: { notesSaved: mocks.notesSaved },
  onEvent: (name: string, f: (p: unknown) => void) => {
    mocks.handlers.set(name, f);
    return () => mocks.handlers.delete(name);
  },
}));

const { initSaveOnQuit } = await import('../saveOnQuit');

const memo = (text: MemoText, id: number): Memo => ({
  id, ...text, project_id: null, confidential: false, source: 'typed', tags: [],
  created_at: '2026-12-10T11:00:00+01:00', updated_at: '2026-12-10T11:00:00+01:00', revision: 1,
});
const summary = (text: MemoText, id: number): MemoSummary => {
  const { body, ...rest } = memo(text, id);
  return { ...rest, first_line: body.split('\n')[0] ?? '', excerpt: '' };
};

/** A note open in an editor, `body` typed in it and not saved yet. */
function openNote(id: number, body: string, update: (id: number, patch: Partial<MemoText>) => Promise<MemoSummary>) {
  let text: MemoText = { title: 'Journal', body: 'Début' };
  const s = new MemoAutosave({
    read: () => ({ ...text }),
    size: () => text.body.length,
    create: vi.fn(),
    update,
    get: vi.fn(),
    remove: vi.fn(async () => null),
    stored: vi.fn(),
    failed: vi.fn(),
  });
  s.loaded(memo(text, id));
  text = { title: 'Journal', body };
  s.typed();
  return s;
}

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  mocks.notesSaved.mockClear();
  stop = initSaveOnQuit();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe('saving the open notes when the app quits', () => {
  it('writes every open note at once, then answers the app', async () => {
    const order: string[] = [];
    const update = vi.fn(async (id: number, patch: Partial<MemoText>) => {
      order.push(`update ${id}`);
      return summary({ title: 'Journal', body: patch.body ?? '' }, id);
    });
    mocks.notesSaved.mockImplementation(async () => (order.push('notes_saved'), null));
    // A large note: its save would otherwise wait 1.5 s after the last key.
    const big = openNote(1, 'a'.repeat(600_000), update);
    const small = openNote(2, 'Point Cygne', update);
    mocks.handlers.get('steno://quitting')?.(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledWith(1, { body: 'a'.repeat(600_000) }, 1);
    expect(update).toHaveBeenCalledWith(2, { body: 'Point Cygne' }, 1);
    expect(order.at(-1)).toBe('notes_saved');
    // Nothing is written twice once the delay passes.
    await vi.advanceTimersByTimeAsync(2000);
    expect(update).toHaveBeenCalledTimes(2);
    await Promise.all([big.leave(), small.leave()]);
  });

  it('answers the app after a failed write, and without any open note', async () => {
    const s = openNote(3, 'Texte', vi.fn(async () => Promise.reject('Base de données indisponible.')));
    mocks.handlers.get('steno://quitting')?.(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.notesSaved).toHaveBeenCalledTimes(1);
    await s.leave();
    mocks.handlers.get('steno://quitting')?.(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.notesSaved).toHaveBeenCalledTimes(2);
  });
});
