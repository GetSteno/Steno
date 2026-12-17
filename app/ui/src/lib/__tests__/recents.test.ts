import { describe, expect, it } from 'vitest';
import { mergeRecents } from '../recents.svelte';
import type { MeetingSummary, MemoSummary } from '../types';

const meeting = (id: string, at: string): MeetingSummary => ({ id, title: id, started_at: at, status: 'done' }) as MeetingSummary;
const memo = (id: number, at: string): MemoSummary => ({
  id, title: `n${id}`, first_line: '', excerpt: '', project_id: null, confidential: false, source: 'typed', tags: [], created_at: at, updated_at: at,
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
