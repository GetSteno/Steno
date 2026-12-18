import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memo, MemoSummary } from '../types';
import { MemoAutosave, memoSaveDelay, type MemoText } from '../memos';

// The save logic of the note editor, without the component: when it writes, what a reload may
// change, and what leaving does.

const memo = (text: MemoText, id = 4): Memo => ({
  id, ...text, project_id: null, confidential: false, source: 'typed', tags: [],
  created_at: '2026-12-10T11:00:00+01:00', updated_at: '2026-12-10T11:00:00+01:00',
});

// What `update_memo` answers: the note without its body (#1111).
const summary = (text: MemoText, id = 4): MemoSummary => {
  const { body, ...rest } = memo(text, id);
  return { ...rest, first_line: body.split('\n')[0] ?? '', excerpt: '' };
};

let text: MemoText;
let io: {
  read: () => MemoText;
  size: () => number;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  stored: ReturnType<typeof vi.fn>;
  failed: ReturnType<typeof vi.fn>;
};
function saver(m: Memo | null) {
  const s = new MemoAutosave(io as never);
  if (m) s.loaded(m);
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  text = { title: '', body: '' };
  io = {
    read: () => ({ ...text }),
    size: () => text.body.length,
    create: vi.fn(async (x: MemoText) => memo(x, 9)),
    update: vi.fn(async (id: number, patch: Partial<MemoText>) => summary({ ...text, ...patch }, id)),
    remove: vi.fn(async () => null),
    stored: vi.fn(),
    failed: vi.fn(),
  };
});
afterEach(() => vi.useRealTimers());

describe('MemoAutosave', () => {
  it('writes 400 ms after the last change, only what changed', async () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: 'Atelier', body: 'Texte plus long' };
    s.typed();
    await vi.advanceTimersByTimeAsync(399);
    expect(io.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(io.update).toHaveBeenCalledWith(4, { body: 'Texte plus long' });
  });

  it('creates a new note once, at the first character', async () => {
    let done!: (m: Memo) => void;
    io.create.mockImplementationOnce(() => new Promise<Memo>((r) => (done = r)));
    const s = saver(null);
    text = { title: '', body: ' ' };
    s.typed();
    expect(io.create).not.toHaveBeenCalled();
    text = { title: '', body: 'a' };
    s.typed();
    await vi.advanceTimersByTimeAsync(0);
    expect(io.create).toHaveBeenCalledWith({ title: '', body: 'a' });
    text = { title: '', body: 'ab' };
    s.typed();
    void s.save();
    done(memo({ title: '', body: 'a' }, 9));
    await vi.advanceTimersByTimeAsync(0);
    expect(io.create).toHaveBeenCalledTimes(1);
    expect(s.id).toBe(9);
    expect(io.update).toHaveBeenCalledWith(9, { body: 'ab' });
  });

  it('after a failed creation, retries once per pause in typing, not at every key', async () => {
    io.create.mockRejectedValue('Projet introuvable.');
    const s = saver(null);
    text = { title: '', body: 'a' };
    s.typed();
    await vi.advanceTimersByTimeAsync(0);
    expect(io.create).toHaveBeenCalledTimes(1);
    expect(io.failed).toHaveBeenCalledTimes(1);
    // Keys typed quickly: no new attempt, no new error, until the user pauses.
    for (const body of ['ab', 'abc', 'abcd']) {
      text = { title: '', body };
      s.typed();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(io.create).toHaveBeenCalledTimes(1);
    expect(io.failed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(io.create).toHaveBeenCalledTimes(2);
    expect(io.create).toHaveBeenLastCalledWith({ title: '', body: 'abcd' });
    expect(io.failed).toHaveBeenCalledTimes(2);
    // Once it works, the note exists and the next keys update it.
    io.create.mockImplementation(async (x: MemoText) => memo(x, 9));
    text = { title: '', body: 'abcde' };
    s.typed();
    await vi.advanceTimersByTimeAsync(400);
    expect(io.create).toHaveBeenCalledTimes(3);
    expect(s.id).toBe(9);
    text = { title: '', body: 'abcdef' };
    s.typed();
    await vi.advanceTimersByTimeAsync(400);
    expect(io.update).toHaveBeenCalledWith(9, { body: 'abcdef' });
    expect(io.failed).toHaveBeenCalledTimes(2);
  });

  it('a reload changes only clean fields without focus, and a focused one when it is left', () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: 'Atelier', body: 'Texte modifié' };
    const set = s.merge({ title: 'Atelier v2', body: 'Autre texte' }, { title: true, body: false });
    expect(set).toEqual({});
    expect(s.blurred('title')).toBe('Atelier v2');
    text.title = 'Atelier v2';
    expect(s.blurred('body')).toBeUndefined();
    expect(s.merge({ title: 'Atelier v3', body: 'Autre texte' }, { title: false, body: false })).toEqual({ title: 'Atelier v3' });
  });

  it('a partial reload changes only the fields it carries and keeps a pending one', () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: 'Atelier', body: 'Texte' };
    // A newer body seen while the body had focus waits for the body to be left.
    expect(s.merge({ title: 'Atelier', body: 'Autre texte' }, { title: false, body: true })).toEqual({});
    // A title change alone (a `meta` event) leaves that pending body alone.
    expect(s.merge({ title: 'Atelier v2' }, { title: false, body: true })).toEqual({ title: 'Atelier v2' });
    text.title = 'Atelier v2';
    expect(s.blurred('body')).toBe('Autre texte');
  });

  it('a value from elsewhere waiting for blur is dropped once the user saved that field', async () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: 'Atelier', body: 'Texte' };
    // Changed elsewhere while the body had focus: waits for the body to be left.
    expect(s.merge({ title: 'Atelier', body: 'Autre texte' }, { title: false, body: true })).toEqual({});
    text = { title: 'Atelier', body: 'Texte xyz' };
    s.typed();
    await vi.advanceTimersByTimeAsync(400);
    expect(io.update).toHaveBeenCalledWith(4, { body: 'Texte xyz' });
    // What the user saved is newer: leaving the body keeps it.
    expect(s.blurred('body')).toBeUndefined();
  });

  it('a creation drops any value waiting for blur', async () => {
    const s = saver(null);
    text = { title: '', body: '' };
    s.merge({ title: 'Ailleurs' }, { title: true, body: false });
    text = { title: 'Courses', body: 'a' };
    s.typed();
    await vi.advanceTimersByTimeAsync(0);
    expect(io.create).toHaveBeenCalledTimes(1);
    expect(s.blurred('title')).toBeUndefined();
  });

  it('reports which fields each write stored', async () => {
    const s = saver(null);
    text = { title: '', body: 'a' };
    s.typed();
    await vi.advanceTimersByTimeAsync(0);
    expect(io.stored).toHaveBeenLastCalledWith(expect.objectContaining({ id: 9 }), true, ['title', 'body']);
    text = { title: '', body: 'ab' };
    s.typed();
    await vi.advanceTimersByTimeAsync(400);
    expect(io.stored).toHaveBeenLastCalledWith(expect.objectContaining({ id: 9 }), false, ['body']);
    text = { title: 'Courses', body: 'ab' };
    s.typed();
    await vi.advanceTimersByTimeAsync(400);
    expect(io.stored).toHaveBeenLastCalledWith(expect.objectContaining({ id: 9 }), false, ['title']);
  });

  it('never writes an empty note, deletes it when left if the user emptied it', async () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: ' ', body: '' };
    s.typed();
    await vi.advanceTimersByTimeAsync(1000);
    await s.leave();
    expect(io.update).not.toHaveBeenCalled();
    expect(io.remove).toHaveBeenCalledWith(4);
  });

  it('a body amended after leaving is written after the leaving save', async () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: 'Atelier', body: 'Voir [[Nouvelle' };
    s.typed();
    const left = s.leave();
    const amended = s.amend('Voir [Nouvelle](steno:note/9)');
    await left;
    expect(await amended).toBe(true);
    expect(io.update.mock.calls).toEqual([
      [4, { body: 'Voir [[Nouvelle' }],
      [4, { body: 'Voir [Nouvelle](steno:note/9)' }],
    ]);
  });

  it('amending writes nothing to a note deleted when left, never created, or deleted by the user', async () => {
    const emptied = saver(memo({ title: 'Atelier', body: 'Texte' }));
    text = { title: '', body: '' };
    emptied.typed();
    await emptied.leave();
    expect(await emptied.amend('[Nouvelle](steno:note/9)')).toBe(false);

    const never = new MemoAutosave(io as never);
    await never.leave();
    expect(await never.amend('[Nouvelle](steno:note/9)')).toBe(false);

    const deleted = saver(memo({ title: 'Atelier', body: 'Texte' }));
    await deleted.remove();
    expect(await deleted.amend('[Nouvelle](steno:note/9)')).toBe(false);
    expect(io.update).not.toHaveBeenCalled();
  });

  it('an amend that fails is reported and answers false', async () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    await s.leave();
    io.update.mockRejectedValueOnce('Base de données indisponible.');
    expect(await s.amend('[Nouvelle](steno:note/9)')).toBe(false);
    expect(io.failed).toHaveBeenCalledWith('Base de données indisponible.');
  });

  it('leaving a note never loaded does nothing', async () => {
    const s = new MemoAutosave(io as never, { creates: false });
    await s.leave();
    expect(io.create).not.toHaveBeenCalled();
    expect(io.remove).not.toHaveBeenCalled();
  });

  it('memoSaveDelay scales with size', () => {
    expect([0, 99_999, 100_000, 300_000, 500_000, 2_000_000].map(memoSaveDelay)).toEqual([400, 400, 400, 950, 1500, 1500]);
  });

  it('a 600,000-character note is saved 1.5 s after the last key, not before', async () => {
    const s = saver(memo({ title: 'Journal', body: 'a'.repeat(600_000) }));
    text = { title: 'Journal', body: 'a'.repeat(600_000) + 'b' };
    s.typed();
    await vi.advanceTimersByTimeAsync(1400);
    expect(io.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(io.update).toHaveBeenCalledWith(4, { body: text.body });
  });

  it('typing does not read the text until the save', async () => {
    const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
    const read = vi.fn(() => ({ ...text }));
    io.read = read;
    for (let i = 0; i < 50; i++) {
      text = { title: 'Atelier', body: 'Texte' + 'x'.repeat(i + 1) };
      s.typed();
    }
    expect(read).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(read).toHaveBeenCalledTimes(1);
    expect(io.update).toHaveBeenCalledWith(4, { body: 'Texte' + 'x'.repeat(50) });
  });

  it('leaving a large note within the delay saves it', async () => {
    const s = saver(memo({ title: 'Journal', body: 'a'.repeat(600_000) }));
    text = { title: 'Journal', body: 'a'.repeat(600_000) + ' fin' };
    s.typed();
    await vi.advanceTimersByTimeAsync(200);
    expect(io.update).not.toHaveBeenCalled();
    await s.leave();
    expect(io.update).toHaveBeenCalledWith(4, { body: text.body });
    await vi.advanceTimersByTimeAsync(2000);
    expect(io.update).toHaveBeenCalledTimes(1);
  });
});
