import { describe, expect, it } from 'vitest';
import { applyMemoChange } from '../memos';
import type { MemoSummary, MemosChanged } from '../types';

// One `steno://memos` event applied to a list of note summaries (#1111): the changed row is
// patched, moved, inserted or removed without asking the core again.

const memo = (id: number, updated_at: string, extra: Partial<MemoSummary> = {}): MemoSummary => ({
  id, title: `Note ${id}`, first_line: '', excerpt: '', project_id: null, confidential: false, source: 'typed', tags: [],
  created_at: '2026-12-01T09:00:00Z', updated_at, revision: 1, ...extra,
});
/** Most recently updated first, as `list_memo_summaries` answers. */
const list = (): MemoSummary[] => [
  memo(3, '2026-12-10T12:00:00Z'),
  memo(2, '2026-12-09T12:00:00Z', { project_id: 3 }),
  memo(1, '2026-12-08T12:00:00Z', { project_id: 3 }),
];
const ids = (l: MemoSummary[] | null) => l?.map((m) => m.id);
const ev = (memo: MemoSummary, change: MemosChanged['change'] = 'body'): MemosChanged => ({ id: memo.id, change, memo, write_id: null, links_changed: false });

describe('applyMemoChange', () => {
  it('moves a note whose body changed to the top, with its new first line', () => {
    const out = applyMemoChange(list(), ev(memo(1, '2026-12-11T08:00:00Z', { first_line: 'Nouvelle première ligne' })));
    expect(ids(out)).toEqual([1, 3, 2]);
    expect(out![0].first_line).toBe('Nouvelle première ligne');
  });

  it('removes a deleted note', () => {
    expect(ids(applyMemoChange(list(), { id: 2, change: 'deleted', memo: null, write_id: null, links_changed: false }))).toEqual([3, 1]);
  });

  it('asks for a fetch when the event names no note', () => {
    expect(applyMemoChange(list(), { id: null, change: 'meta', memo: null, write_id: null, links_changed: false })).toBeNull();
  });

  it('leaves a new note sorting after the last row for a later page, unless the list is complete', () => {
    const old = memo(9, '2026-12-01T12:00:00Z');
    expect(ids(applyMemoChange(list(), ev(old)))).toEqual([3, 2, 1]);
    expect(ids(applyMemoChange(list(), ev(old), { complete: true }))).toEqual([3, 2, 1, 9]);
  });

  it('places a note by the instant it changed, not by the text of its date (#1151)', () => {
    // Clocks go back: 02:10+01:00 is twenty minutes after 02:50+02:00. Travel: 09:00-05:00 is
    // after 10:00+01:00. As text, each pair sorts the other way.
    const autumn = [memo(5, '2026-10-25T02:50:00+02:00')];
    expect(ids(applyMemoChange(autumn, ev(memo(6, '2026-10-25T02:10:00+01:00'))))).toEqual([6, 5]);
    const trip = [memo(5, '2026-11-03T10:00:00+01:00')];
    expect(ids(applyMemoChange(trip, ev(memo(6, '2026-11-03T09:00:00-05:00'))))).toEqual([6, 5]);
    expect(ids(applyMemoChange([memo(6, '2026-11-03T09:00:00-05:00')], ev(memo(5, '2026-11-03T10:00:00+01:00')), { complete: true }))).toEqual([6, 5]);
  });

  it('inserts a new note at its place by (updated_at, id)', () => {
    expect(ids(applyMemoChange(list(), ev(memo(8, '2026-12-09T12:00:00Z'))))).toEqual([3, 8, 2, 1]);
  });

  it('removes a note that no longer passes `keep`', () => {
    const moved = memo(2, '2026-12-11T08:00:00Z', { project_id: 4 });
    expect(ids(applyMemoChange(list().slice(1), ev(moved, 'meta'), { keep: (m) => m.project_id === 3 }))).toEqual([1]);
  });

  it('with the fixed order, replaces a row in place and ignores an unknown note', () => {
    const out = applyMemoChange(list(), ev(memo(2, '2026-12-11T08:00:00Z', { title: 'Budget revu' })), { order: 'fixed' });
    expect(ids(out)).toEqual([3, 2, 1]);
    expect(out![1].title).toBe('Budget revu');
    expect(ids(applyMemoChange(list(), ev(memo(9, '2026-12-11T08:00:00Z')), { order: 'fixed' }))).toEqual([3, 2, 1]);
  });

  it('asks for a fetch when a row leaves a list full at `limit`, and keeps a full list at `limit`', () => {
    const full = [...list(), memo(0, '2026-12-07T12:00:00Z'), memo(-1, '2026-12-06T12:00:00Z'), memo(-2, '2026-12-05T12:00:00Z')];
    expect(applyMemoChange(full, { id: 2, change: 'deleted', memo: null, write_id: null, links_changed: false }, { limit: 6 })).toBeNull();
    expect(ids(applyMemoChange(full, ev(memo(7, '2026-12-11T08:00:00Z')), { limit: 6 }))).toEqual([7, 3, 2, 1, 0, -1]);
  });

  it('gives an equal array for an event that changes nothing', () => {
    const l = list();
    expect(applyMemoChange(l, ev(l[1], 'meta'))).toEqual(l);
    expect(applyMemoChange(l, { id: 42, change: 'deleted', memo: null, write_id: null, links_changed: false })).toEqual(l);
  });
});
