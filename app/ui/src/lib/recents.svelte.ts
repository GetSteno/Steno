// « Récents » (sidebar): the latest notes and meetings in one list.
import { api, onEvent } from './api';
import type { MeetingSummary, MemoSummary } from './types';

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

let started = false;
/** Loads the latest notes, and reloads them when notes change. */
export function initRecentMemos(): void {
  if (started) return;
  started = true;
  const load = () =>
    api
      .listMemoSummaries({ limit: 6 })
      .then((p) => {
        recents.memos = p.memos;
      })
      .catch(() => {});
  load();
  onEvent('steno://memos', load);
}
