import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Memo, MemoSummary } from '../types';
import { MEMO_MAX_BODY_BYTES, MEMO_RETRY_MS, MEMO_SAVE_MAX_WAIT_MS, MemoAutosave, memoBodyBytes, memoSaveDelay, type MemoText } from '../memos';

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
  unsaved: ReturnType<typeof vi.fn>;
  bytes: ReturnType<typeof vi.fn>;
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
    unsaved: vi.fn(),
    bytes: vi.fn(),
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
    // Still failing: reported once (the note says it is not saved meanwhile, #1149).
    expect(io.failed).toHaveBeenCalledTimes(1);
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
    expect(io.failed).toHaveBeenCalledTimes(1);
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

  describe('a write that fails (#1149)', () => {
    it('keeps the text, says it is not saved, tries again, and says so once saved', async () => {
      io.update.mockRejectedValue(new Error('Base de données verrouillée.'));
      const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
      text = { title: 'Atelier', body: 'Texte modifié' };
      s.typed();
      await vi.advanceTimersByTimeAsync(400);
      expect(s.failing).toBe(true);
      expect(io.unsaved).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Base de données verrouillée.' }));
      expect(io.failed).toHaveBeenCalledTimes(1);
      // Tried again on its own, with growing waits; the toast is not repeated.
      await vi.advanceTimersByTimeAsync(MEMO_RETRY_MS[0]);
      expect(io.update).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(MEMO_RETRY_MS[1] - 1);
      expect(io.update).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(io.update).toHaveBeenCalledTimes(3);
      expect(io.failed).toHaveBeenCalledTimes(1);
      io.update.mockImplementation(async (id: number, patch: Partial<MemoText>) => summary({ ...text, ...patch }, id));
      await vi.advanceTimersByTimeAsync(MEMO_RETRY_MS[2]);
      expect(io.update).toHaveBeenLastCalledWith(4, { body: 'Texte modifié' });
      expect(s.failing).toBe(false);
      expect(io.unsaved).toHaveBeenLastCalledWith(null);
      // Saved: nothing more is tried.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(io.update).toHaveBeenCalledTimes(4);
    });

    it('a failed update then leaving: one more try, nothing tried after', async () => {
      io.update.mockRejectedValue(new Error('Disque plein.'));
      const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
      text = { title: 'Atelier', body: 'Texte à garder' };
      s.typed();
      await vi.advanceTimersByTimeAsync(400);
      expect(s.failing).toBe(true);
      await s.leave();
      expect(io.update).toHaveBeenCalledTimes(2);
      expect(io.update).toHaveBeenLastCalledWith(4, { body: 'Texte à garder' });
      expect(io.remove).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(io.update).toHaveBeenCalledTimes(2);
      expect(io.failed).toHaveBeenCalledTimes(1);
    });

    it('typing after a failure tries again after the pause, not at the retry time', async () => {
      io.update.mockRejectedValueOnce(new Error('Base de données verrouillée.'));
      const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
      text = { title: 'Atelier', body: 'Texte 1' };
      s.typed();
      await vi.advanceTimersByTimeAsync(400);
      text = { title: 'Atelier', body: 'Texte 12' };
      s.typed();
      await vi.advanceTimersByTimeAsync(400);
      expect(io.update).toHaveBeenLastCalledWith(4, { body: 'Texte 12' });
      expect(s.failing).toBe(false);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(io.update).toHaveBeenCalledTimes(2);
    });

    it('a body over 1 MiB is not sent, is reported, and is not tried again until shortened', async () => {
      const s = saver(memo({ title: 'Atelier', body: 'Texte' }));
      // 'é' is two bytes: 600,000 characters are 1.2 MB though under a million characters.
      text = { title: 'Atelier', body: 'é'.repeat(600_000) };
      s.typed();
      await vi.advanceTimersByTimeAsync(MEMO_SAVE_MAX_WAIT_MS);
      expect(io.update).not.toHaveBeenCalled();
      expect(s.failing).toBe(true);
      expect(io.failed).toHaveBeenCalledTimes(1);
      expect(io.bytes).toHaveBeenLastCalledWith(1_200_000);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(io.update).not.toHaveBeenCalled();
      // Shortened under the limit: saved.
      text = { title: 'Atelier', body: 'é'.repeat(500_000) };
      s.typed();
      await vi.advanceTimersByTimeAsync(MEMO_SAVE_MAX_WAIT_MS);
      expect(io.update).toHaveBeenCalledTimes(1);
      expect(io.bytes).toHaveBeenLastCalledWith(1_000_000);
      expect(s.failing).toBe(false);
    });

    it('measures bytes like the core, and never encodes a small note', () => {
      expect(memoBodyBytes('court')).toBeNull();
      expect(memoBodyBytes('a'.repeat(MEMO_MAX_BODY_BYTES))).toBe(MEMO_MAX_BODY_BYTES);
      expect(memoBodyBytes('€'.repeat(400_000))).toBe(1_200_000);
      expect(memoBodyBytes('😀'.repeat(200_000))).toBe(800_000);
      const encode = vi.spyOn(TextEncoder.prototype, 'encode');
      expect(memoBodyBytes('a'.repeat(300_000))).toBeNull();
      expect(encode).not.toHaveBeenCalled();
      encode.mockRestore();
    });
  });

  it('typing without a pause longer than the maximum wait still saves every 5 s', async () => {
    const s = saver(memo({ title: 'Atelier', body: '' }));
    // A key every 100 ms for 12 s: the pause never comes.
    for (let i = 1; i <= 120; i++) {
      text = { title: 'Atelier', body: 'x'.repeat(i) };
      s.typed();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(io.update).toHaveBeenCalledTimes(2);
    expect(io.update).toHaveBeenNthCalledWith(1, 4, { body: 'x'.repeat(MEMO_SAVE_MAX_WAIT_MS / 100) });
    await vi.advanceTimersByTimeAsync(400);
    expect(io.update).toHaveBeenCalledTimes(3);
    expect(io.update).toHaveBeenLastCalledWith(4, { body: 'x'.repeat(120) });
  });
});
