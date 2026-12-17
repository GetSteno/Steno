// The home screen's day (« Aujourd’hui »): what happened and what is planned on the local calendar
// day, in time order. Pure functions; the screen calls them.
import { calendarDate } from './format';
import type { Meeting, MeetingSummary, MemoSummary, UpcomingEvent } from './types';

export type DayItem =
  | { kind: 'meeting'; at: string; meeting: MeetingSummary } // held or live, started today
  | { kind: 'planned'; at: string; meeting: Meeting } // planned meeting scheduled today
  | { kind: 'event'; at: string; event: UpcomingEvent } // calendar event, not linked to a shown meeting
  | { kind: 'memo'; at: string; memo: MemoSummary }; // note created today
export type Day = { allDay: UpcomingEvent[]; items: DayItem[]; nowIndex: number };

/** `iso` falls on the same local calendar day as `now`. */
export function sameLocalDay(iso: string, now: Date): boolean {
  const d = calendarDate(iso); // a date-only value (all-day event) is local midnight, not UTC
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

const RANK: Record<DayItem['kind'], number> = { meeting: 0, planned: 1, event: 2, memo: 3 };

export function buildDay(input: { now: Date; meetings: MeetingSummary[]; planned: Meeting[]; events: UpcomingEvent[]; memos: MemoSummary[] }): Day {
  const { now } = input;
  const today = (iso: string) => sameLocalDay(iso, now);
  const items: DayItem[] = [];
  const shown = new Set<string>();
  for (const meeting of input.meetings) {
    if (meeting.status === 'planned' || !today(meeting.started_at)) continue;
    shown.add(meeting.id);
    items.push({ kind: 'meeting', at: meeting.started_at, meeting });
  }
  for (const meeting of input.planned) {
    if (!today(meeting.started_at)) continue;
    shown.add(meeting.id);
    items.push({ kind: 'planned', at: meeting.started_at, meeting });
  }
  const allDay: UpcomingEvent[] = [];
  for (const event of input.events) {
    if (event.all_day) {
      if (today(event.start)) allDay.push(event);
      continue;
    }
    // The calendar returns what overlaps the coming hours: an event under way stays (at its start
    // time, before the now line); one that has ended goes.
    if (!today(event.start) || new Date(event.end).getTime() <= now.getTime()) continue;
    if (event.meeting_id !== null && shown.has(event.meeting_id)) continue;
    items.push({ kind: 'event', at: event.start, event });
  }
  for (const memo of input.memos) {
    if (today(memo.created_at)) items.push({ kind: 'memo', at: memo.created_at, memo });
  }
  items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || RANK[a.kind] - RANK[b.kind]);
  const next = items.findIndex((i) => new Date(i.at).getTime() > now.getTime());
  return { allDay, items, nowIndex: next === -1 ? items.length : next };
}

/** Milliseconds from `now` to the next local midnight (always > 0). */
export function msUntilMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}
