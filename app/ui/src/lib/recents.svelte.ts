// « Récents » (sidebar): the latest notes and meetings in one list.
import { api, onEvent } from './api';
import { applyMemoChange } from './memos';
import { MemoReads } from './memoReads';
import type { MeetingSummary, MemoSummary, MemosChanged } from './types';

export type RecentItem =
  | { kind: 'meeting'; at: string; meeting: MeetingSummary }
  | { kind: 'memo'; at: string; memo: MemoSummary };

/**
 * Meetings (by `started_at`, a live one included) and notes (by `updated_at`) in one list, most
 * recent first; on a tie the meeting comes first. Keeps the first `n`.
 */
export function mergeRecents(meetings: MeetingSummary[], memos: MemoSummary[], n = 6): RecentItem[] {
  const items: RecentItem[] = [
    ...meetings.map((meeting): RecentItem => ({ kind: 'meeting', at: meeting.started_at, meeting })),
    ...memos.map((memo): RecentItem => ({ kind: 'memo', at: memo.updated_at, memo })),
  ];
  const ms = (i: RecentItem) => new Date(i.at).getTime();
  // Array.prototype.sort is stable: meetings were listed first, so they win a tie.
  return items.sort((a, b) => ms(b) - ms(a)).slice(0, n);
}

class RecentMemos {
  /** The latest notes (summaries), replaced whole, never mutated: not proxied. */
  memos = $state.raw<MemoSummary[]>([]);
}
export const recents = new RecentMemos();

/** Notes shown in Récents: the sidebar never shows more, and never pages. */
const RECENT_MEMOS = 6;

let started = false;
/** Loads the latest notes, then patches the changed one on `steno://memos` (reloads only when it must). */
export function initRecentMemos(): void {
  if (started) return;
  started = true;
  // A newer load replaces an older one still in flight.
  let seq = 0;
  // A note changed while the list is read: the late read never undoes it.
  const reads = new MemoReads();
  const load = () => {
    const my = ++seq;
    reads
      .read(api.listMemoSummaries({ limit: RECENT_MEMOS }), { limit: RECENT_MEMOS })
      .then((p) => {
        if (my === seq) recents.memos = p.memos;
      })
      .catch(() => {});
  };
  load();
  onEvent('steno://memos', (ev: MemosChanged) => {
    reads.saw(ev);
    const list = recents.memos;
    // Fewer rows than the cap: every note is shown, a note sorting last is appended.
    const patched = applyMemoChange(list, ev, { limit: RECENT_MEMOS, complete: list.length < RECENT_MEMOS });
    if (patched) recents.memos = patched;
    else load();
  });
}
