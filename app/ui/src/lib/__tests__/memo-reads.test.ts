import { describe, expect, it } from 'vitest';
import { MemoReads } from '../memoReads';
import type { MemoPage, MemoSummary, MemosChanged } from '../types';

// A list read before a write but answered after its `steno://memos` event (#1155): the read holds
// the note as it was, and must not undo the patched row.

const memo = (id: number, at: string, over: Partial<MemoSummary> = {}): MemoSummary => ({
  id, title: '', first_line: `note ${id}`, excerpt: '', project_id: null, confidential: false, source: 'typed', tags: [],
  created_at: '2026-11-20T09:00:00Z', updated_at: at, revision: 1, ...over,
});
const page = (memos: MemoSummary[], more = false): MemoPage => ({ memos, next: more ? { updated_at: memos.at(-1)!.updated_at, id: memos.at(-1)!.id } : null, total: memos.length });

/** A read the test answers when it wants: the core's reply delivered late. */
function deferred() {
  let resolve!: (p: MemoPage) => void;
  const promise = new Promise<MemoPage>((r) => (resolve = r));
  return { promise, resolve };
}
const changed = (m: MemoSummary): MemosChanged => ({ id: m.id, change: 'body', memo: m, write_id: null, links_changed: false });
const ids = (p: MemoPage) => p.memos.map((m) => m.id);

describe('MemoReads', () => {
  it('a read answered after a save keeps the saved row, not the one it read', async () => {
    const reads = new MemoReads();
    const old = memo(2, '2026-11-26T10:00:00Z', { first_line: 'Ancienne ligne' });
    const pending = deferred();
    const read = reads.read(pending.promise);
    // The save lands and its event arrives before the list read before it.
    const saved = memo(2, '2026-11-26T10:05:00Z', { first_line: 'Nouvelle ligne' });
    reads.saw(changed(saved));
    pending.resolve(page([memo(3, '2026-11-26T10:01:00Z'), old, memo(1, '2026-11-25T08:00:00Z')]));
    const got = await read;
    // The saved row moves to the top, as the event put it.
    expect(ids(got)).toEqual([2, 3, 1]);
    expect(got.memos[0].first_line).toBe('Nouvelle ligne');
  });

  it('keeps the row read when it is newer than the event (compared as instants)', async () => {
    const reads = new MemoReads();
    const pending = deferred();
    const read = reads.read(pending.promise);
    // Same instant written two ways: the event's is older by one second.
    reads.saw(changed(memo(2, '2026-11-26T11:00:00+01:00', { first_line: 'Plus ancienne' })));
    pending.resolve(page([memo(2, '2026-11-26T10:00:01Z', { first_line: 'Plus récente' })]));
    expect((await read).memos[0].first_line).toBe('Plus récente');
  });

  it('a note deleted during the read leaves it; one created is added where it sorts', async () => {
    const reads = new MemoReads();
    const pending = deferred();
    const read = reads.read(pending.promise);
    reads.saw({ id: 3, change: 'deleted', memo: null, write_id: null, links_changed: false });
    reads.saw({ id: 9, change: 'body', memo: memo(9, '2026-11-26T12:00:00Z'), write_id: null, links_changed: false });
    pending.resolve(page([memo(3, '2026-11-26T10:01:00Z'), memo(1, '2026-11-25T08:00:00Z')]));
    expect(ids(await read)).toEqual([9, 1]);
  });

  it('a changed note that no longer passes the filter leaves; one sorting past a partial page is not added', async () => {
    const reads = new MemoReads();
    const pending = deferred();
    const read = reads.read(pending.promise, { keep: (m) => m.project_id === 1 });
    reads.saw(changed(memo(2, '2026-11-26T12:00:00Z', { project_id: null })));
    // Older than the last row of a page that has a next one: it belongs to a later page.
    reads.saw(changed(memo(7, '2026-11-01T08:00:00Z', { project_id: 1 })));
    pending.resolve(page([memo(2, '2026-11-26T10:00:00Z', { project_id: 1 }), memo(1, '2026-11-25T08:00:00Z', { project_id: 1 })], true));
    expect(ids(await read)).toEqual([1]);
  });

  it('respects the limit and the fixed order of a search or a later page', async () => {
    const reads = new MemoReads();
    const a = deferred();
    const b = deferred();
    const limited = reads.read(a.promise, { limit: 2 });
    const fixed = reads.read(b.promise, { order: 'fixed' });
    reads.saw(changed(memo(5, '2026-11-26T12:00:00Z', { first_line: 'Neuve' })));
    reads.saw(changed(memo(9, '2026-11-26T12:30:00Z')));
    a.resolve(page([memo(4, '2026-11-26T10:00:00Z'), memo(3, '2026-11-25T10:00:00Z')]));
    b.resolve(page([memo(1, '2026-11-20T10:00:00Z'), memo(5, '2026-11-21T10:00:00Z')]));
    expect(ids(await limited)).toEqual([9, 5]);
    // Replaced in place, nothing added, nothing moved.
    const f = await fixed;
    expect(ids(f)).toEqual([1, 5]);
    expect(f.memos[1].first_line).toBe('Neuve');
  });

  it('only changes seen after the read started count, and nothing is kept once no read is in flight', async () => {
    const reads = new MemoReads();
    const first = deferred();
    const r1 = reads.read(first.promise);
    reads.saw(changed(memo(1, '2026-11-26T12:00:00Z', { first_line: 'Vue par la première' })));
    const second = deferred();
    const r2 = reads.read(second.promise);
    first.resolve(page([memo(1, '2026-11-26T10:00:00Z')]));
    second.resolve(page([memo(1, '2026-11-26T10:00:00Z', { first_line: 'Lue' })]));
    expect((await r1).memos[0].first_line).toBe('Vue par la première');
    // The change came before the second read started: the core had it already.
    expect((await r2).memos[0].first_line).toBe('Lue');
    // No read in flight: an event is not kept, and a later read is given back as is.
    reads.saw(changed(memo(1, '2026-11-26T13:00:00Z')));
    const rows = [memo(1, '2026-11-26T10:00:00Z')];
    expect((await reads.read(Promise.resolve(page(rows)))).memos).toBe(rows);
  });

  it('a failed read is given back as a failure and leaves nothing behind', async () => {
    const reads = new MemoReads();
    const failing = reads.read(Promise.reject(new Error('core indisponible')));
    reads.saw(changed(memo(1, '2026-11-26T12:00:00Z')));
    await expect(failing).rejects.toThrow('core indisponible');
    const rows = [memo(1, '2026-11-26T10:00:00Z')];
    expect((await reads.read(Promise.resolve(page(rows)))).memos).toBe(rows);
  });

  it('merges a 5,000-note read in linear time', async () => {
    const reads = new MemoReads();
    const rows = Array.from({ length: 5000 }, (_, i) => memo(5000 - i, new Date(Date.UTC(2026, 10, 26) - i * 60_000).toISOString()));
    const pending = deferred();
    const read = reads.read(pending.promise, { order: 'fixed' });
    for (let i = 1; i <= 50; i++) reads.saw(changed({ ...rows[i * 90], first_line: `changée ${i}` }));
    const t0 = performance.now();
    pending.resolve(page(rows));
    const got = await read;
    expect(performance.now() - t0).toBeLessThan(50);
    expect(got.memos).toHaveLength(5000);
    expect(got.memos[90].first_line).toBe('changée 1');
  });
});
