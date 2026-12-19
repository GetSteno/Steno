import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeRecents } from '../recents.svelte';
import type { MeetingSummary, MemoPage, MemoSummary, MemosChanged } from '../types';

const mocks = vi.hoisted(() => ({
  listMemoSummaries: vi.fn(),
  handlers: new Map<string, Set<(p: unknown) => void>>(),
}));
vi.mock('../api', () => ({
  isTauri: false,
  api: { listMemoSummaries: mocks.listMemoSummaries },
  onEvent: (name: string, f: (p: unknown) => void) => {
    const set = mocks.handlers.get(name) ?? new Set();
    set.add(f);
    mocks.handlers.set(name, set);
    return () => set.delete(f);
  },
  onResync: () => () => {},
}));

const meeting = (id: string, at: string): MeetingSummary => ({ id, title: id, started_at: at, status: 'done' }) as MeetingSummary;
const memo = (id: number, at: string): MemoSummary => ({
  id, title: `n${id}`, first_line: '', excerpt: '', project_id: null, confidential: false, source: 'typed', tags: [], created_at: at, updated_at: at, revision: 1,
});

const key = (l: ReturnType<typeof mergeRecents>) => l.map((i) => (i.kind === 'meeting' ? i.meeting.id : `n${i.memo.id}`));

describe('mergeRecents', () => {
  it('interleaves notes and meetings by date, most recent first', () => {
    const meetings = [meeting('m-today', '2026-11-26T09:30:00+01:00'), meeting('m-yesterday', '2026-11-25T14:00:00+01:00')];
    const memos = [memo(1, '2026-11-26T10:12:00+01:00'), memo(2, '2026-11-24T10:00:00+01:00')];
    expect(key(mergeRecents(meetings, memos))).toEqual(['n1', 'm-today', 'm-yesterday', 'n2']);
  });

  it('keeps the first 6 of 6 + 6', () => {
    const meetings = Array.from({ length: 6 }, (_, i) => meeting(`m${i}`, `2026-11-${20 - i * 2}T10:00:00Z`));
    const memos = Array.from({ length: 6 }, (_, i) => memo(i, `2026-11-${19 - i * 2}T10:00:00Z`));
    const out = mergeRecents(meetings, memos);
    expect(out).toHaveLength(6);
    expect(key(out)).toEqual(['m0', 'n0', 'm1', 'n1', 'm2', 'n2']);
  });

  it('puts the meeting first on a tie', () => {
    const at = '2026-11-26T10:00:00Z';
    expect(key(mergeRecents([meeting('m', at)], [memo(1, at)]))).toEqual(['m', 'n1']);
  });
});

describe('initRecentMemos', () => {
  const page = (memos: MemoSummary[]): MemoPage => ({ memos, next: null, total: memos.length });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const emit = (ev: MemosChanged) => {
    for (const f of mocks.handlers.get('steno://memos') ?? []) f(ev);
  };
  /** A fresh module: `initRecentMemos` starts once per module. */
  async function start(memos: MemoSummary[]) {
    vi.resetModules();
    mocks.handlers.clear();
    mocks.listMemoSummaries.mockReset().mockResolvedValue(page(memos));
    const mod = await import('../recents.svelte');
    mod.initRecentMemos();
    await settle();
    return mod.recents;
  }
  beforeEach(() => mocks.handlers.clear());

  it('a saved note goes to the top of Récents without a list call', async () => {
    const six = Array.from({ length: 6 }, (_, i) => memo(10 - i, `2026-11-2${6 - i}T10:00:00Z`));
    const recents = await start(six);
    expect(recents.memos.map((m) => m.id)).toEqual([10, 9, 8, 7, 6, 5]);
    expect(mocks.listMemoSummaries).toHaveBeenCalledTimes(1);
    expect(mocks.listMemoSummaries).toHaveBeenCalledWith({ limit: 6 });

    const saved = { ...memo(7, '2026-11-27T09:00:00Z'), title: 'Plan revu' };
    emit({ id: 7, change: 'body', memo: saved, write_id: null, links_changed: false });
    await settle();
    expect(recents.memos[0].id).toBe(7);
    expect(recents.memos[0].title).toBe('Plan revu');
    expect(recents.memos).toHaveLength(6);
    expect(mocks.listMemoSummaries).toHaveBeenCalledTimes(1);

    // A shown note deleted from a full list: the note that takes its place is not loaded.
    emit({ id: 9, change: 'deleted', memo: null, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listMemoSummaries).toHaveBeenCalledTimes(2);
  });

  it('a new note joins a list shorter than 6 without a call', async () => {
    const recents = await start([memo(2, '2026-11-26T10:00:00Z'), memo(1, '2026-11-25T10:00:00Z')]);
    emit({ id: 3, change: 'body', memo: memo(3, '2026-11-20T10:00:00Z'), write_id: null, links_changed: false });
    await settle();
    expect(recents.memos.map((m) => m.id)).toEqual([2, 1, 3]);
    expect(mocks.listMemoSummaries).toHaveBeenCalledTimes(1);
  });

  it('several notes changed at once read the list again', async () => {
    const recents = await start([memo(1, '2026-11-25T10:00:00Z')]);
    mocks.listMemoSummaries.mockResolvedValue(page([memo(1, '2026-11-25T10:00:00Z'), memo(4, '2026-11-24T10:00:00Z')]));
    emit({ id: null, change: 'meta', memo: null, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listMemoSummaries).toHaveBeenCalledTimes(2);
    expect(recents.memos.map((m) => m.id)).toEqual([1, 4]);
  });

  it('a list read before a save but answered after its event keeps the saved row (#1155)', async () => {
    const recents = await start([memo(2, '2026-11-26T10:00:00Z'), memo(1, '2026-11-25T10:00:00Z')]);
    // A burst asks for the list again; the core reads it before the next save lands.
    let answer!: (p: MemoPage) => void;
    mocks.listMemoSummaries.mockReturnValueOnce(new Promise<MemoPage>((r) => (answer = r)));
    emit({ id: null, change: 'meta', memo: null, write_id: null, links_changed: false });
    await settle();
    expect(mocks.listMemoSummaries).toHaveBeenCalledTimes(2);
    // The save's event comes first and patches the row…
    const saved = { ...memo(1, '2026-11-26T11:00:00Z'), title: 'Plan revu' };
    emit({ id: 1, change: 'body', memo: saved, write_id: null, links_changed: false });
    await settle();
    expect(recents.memos.map((m) => m.title)).toEqual(['Plan revu', 'n2']);
    // …then the late list, read before the save, lands: the saved row stays.
    answer(page([memo(2, '2026-11-26T10:00:00Z'), memo(1, '2026-11-25T10:00:00Z')]));
    await settle();
    expect(recents.memos.map((m) => m.title)).toEqual(['Plan revu', 'n2']);
  });
});
