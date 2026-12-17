import { describe, expect, it } from 'vitest';
import { buildDay, msUntilMidnight, sameLocalDay } from '../today';
import { memoExcerpt, memoListLabel } from '../memos';
import type { Meeting, MeetingSummary, Memo, UpcomingEvent } from '../types';

// Dates are built with the local constructor: the tests check the local day whatever the UTC offset.
const local = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).toISOString();
const now = new Date(2026, 10, 26, 11, 40);

const meeting = (id: string, started_at: string, p: Partial<MeetingSummary> = {}): MeetingSummary => ({
  id, title: id, title_source: null, started_at, ended_at: null, status: 'done', confidential: false,
  agent_provider: null, correlation: null, call_app: null, correlated: false, open_actions: 0,
  segment_count: 0, snippet: null, ...p,
});
const planned = (id: string, started_at: string): Meeting => ({
  id, title: id, title_source: null, started_at, ended_at: null, status: 'planned', confidential: false,
  agent_provider: null, correlation: null, call_app: null,
});
const event = (id: string, start: string, p: Partial<UpcomingEvent> = {}): UpcomingEvent => ({
  id, title: id, start, end: start, all_day: false, location: null, url: null, notes: null,
  calendar: null, attendees: [], meeting_id: null, ...p,
});
const memo = (id: number, created_at: string, p: Partial<Memo> = {}): Memo => ({
  id, title: `n${id}`, body: '', project_id: null, confidential: false, source: 'typed', tags: [],
  created_at, updated_at: created_at, ...p,
});
const input = { now, meetings: [], planned: [], events: [], memos: [] };

describe('buildDay', () => {
  it('keeps what happened today in local time, not in UTC', () => {
    const day = buildDay({ ...input, meetings: [meeting('a', local(26, 0, 30)), meeting('b', local(25, 23, 50))] });
    expect(day.items.map((i) => i.kind === 'meeting' && i.meeting.id)).toEqual(['a']);
  });

  it('orders by time and puts the now line before the first coming item', () => {
    const day = buildDay({
      ...input,
      meetings: [meeting('daily', local(26, 9, 30))],
      planned: [planned('p1', local(26, 14, 0))],
      events: [event('e1', local(26, 16, 30)), event('past', local(26, 8, 0))],
      memos: [memo(4, local(26, 10, 12))],
    });
    expect(day.items.map((i) => i.kind)).toEqual(['meeting', 'memo', 'planned', 'event']);
    expect(day.nowIndex).toBe(2);
  });

  it('keeps an event under way (before the now line) and drops one that ended', () => {
    const at = new Date(2026, 10, 26, 16, 45);
    const day = buildDay({
      ...input,
      now: at,
      meetings: [meeting('m', local(26, 9))],
      events: [event('underway', local(26, 16, 30), { end: local(26, 17, 0) }), event('over', local(26, 15, 0), { end: local(26, 16, 0) })],
    });
    expect(day.items.map((i) => (i.kind === 'event' ? i.event.id : i.kind))).toEqual(['meeting', 'underway']);
    expect(day.nowIndex).toBe(2);
  });

  it('puts nowIndex at the end when nothing is to come', () => {
    const day = buildDay({ ...input, meetings: [meeting('a', local(26, 9))] });
    expect(day.nowIndex).toBe(1);
  });

  it('breaks ties: meeting, planned, event, memo', () => {
    const at = local(26, 15);
    const day = buildDay({
      ...input,
      memos: [memo(1, at)],
      events: [event('e', at)],
      planned: [planned('p', at)],
      meetings: [meeting('m', at, { status: 'live' })],
    });
    expect(day.items.map((i) => i.kind)).toEqual(['meeting', 'planned', 'event', 'memo']);
  });

  it('shows an event linked to a shown meeting once, as that meeting', () => {
    const day = buildDay({
      ...input,
      planned: [planned('p1', local(26, 14))],
      meetings: [meeting('m1', local(26, 9))],
      events: [event('e1', local(26, 14), { meeting_id: 'p1' }), event('e2', local(26, 15), { meeting_id: 'm1' }), event('e3', local(26, 16), { meeting_id: 'other' })],
    });
    expect(day.items.map((i) => i.kind)).toEqual(['meeting', 'planned', 'event']);
    expect(day.items[2]).toMatchObject({ kind: 'event', event: { id: 'e3' } });
  });

  it('puts all-day events apart', () => {
    const day = buildDay({ ...input, events: [event('off', local(26, 0), { all_day: true }), event('other', local(27, 0), { all_day: true })] });
    expect(day.items).toEqual([]);
    expect(day.allDay.map((e) => e.id)).toEqual(['off']);
  });

  it('puts an all-day event with a date-only start on its local day', () => {
    const day = buildDay({ ...input, events: [event('off', '2026-11-26', { all_day: true }), event('other', '2026-11-27', { all_day: true })] });
    expect(day.allDay.map((e) => e.id)).toEqual(['off']);
  });

  it('ignores planned meetings and notes of other days, and notes edited today but created before', () => {
    const day = buildDay({
      ...input,
      planned: [planned('tomorrow', local(27, 10))],
      memos: [memo(1, local(25, 10), { updated_at: local(26, 10) }), memo(2, local(27, 0, 5))],
      meetings: [meeting('soon', local(26, 13), { status: 'planned' })],
    });
    expect(day.items).toEqual([]);
  });

  it('ignores timed events of other days', () => {
    const day = buildDay({ ...input, events: [event('x', local(27, 9)), event('y', local(25, 9))] });
    expect(day.items).toEqual([]);
  });
});

describe('sameLocalDay', () => {
  it('compares the local calendar day', () => {
    expect(sameLocalDay(local(26, 0, 30), now)).toBe(true);
    expect(sameLocalDay(local(25, 23, 50), now)).toBe(false);
    expect(sameLocalDay('not a date', now)).toBe(false);
  });
});

describe('msUntilMidnight', () => {
  it('counts down to the next local midnight', () => {
    expect(msUntilMidnight(new Date(2026, 10, 26, 23, 59, 30))).toBe(30_000);
  });
  it('is positive at midnight itself', () => {
    expect(msUntilMidnight(new Date(2026, 10, 26, 0, 0, 0))).toBe(24 * 3600_000);
  });
});

describe('memoExcerpt', () => {
  const body = '# Titre\n- [ ] **tâche** pour [Daily CYGNE](steno:meeting/m1)\n';
  it('is readable text, no markdown or reference syntax', () => {
    expect(memoExcerpt({ title: 'T', confidential: false, body })).toBe('Titre');
    expect(memoExcerpt({ title: '', confidential: false, body })).toBe('tâche pour Daily CYGNE');
  });
  it('strips quotes, bullets, numbers, checked boxes and emphasis', () => {
    expect(memoExcerpt({ title: 'T', confidential: false, body: '> `code` et __gras__ ~~barré~~ _it_' })).toBe('code et gras barré it');
    expect(memoExcerpt({ title: 'T', confidential: false, body: '1. un\n+ [x] fait' })).toBe('un');
    expect(memoExcerpt({ title: '', confidential: false, body: '1. un\n+ [x] fait' })).toBe('fait');
  });
  it('is empty when the body has no second line', () => {
    expect(memoExcerpt({ title: '', confidential: false, body: 'seule' })).toBe('');
  });
  it('is cut at max with an ellipsis, empty when confidential', () => {
    expect(memoExcerpt({ title: 'T', confidential: false, body: 'x'.repeat(100) }, 80)).toBe('x'.repeat(80) + '…');
    expect(memoExcerpt({ title: 'T', confidential: true, body: 'secret' })).toBe('');
  });
});

describe('memoListLabel', () => {
  it('never shows the body of an untitled confidential note', () => {
    const base = { body: 'secret', confidential: true, created_at: '2026-11-26T09:00:00Z' };
    expect(memoListLabel({ ...base, title: '' }, 'fr')).toBe('Note confidentielle');
    expect(memoListLabel({ ...base, title: 'Plan' }, 'fr')).toBe('Plan');
    expect(memoListLabel({ ...base, confidential: false, title: '' }, 'fr')).toBe('secret');
  });
});
