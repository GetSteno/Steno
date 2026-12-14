import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Meeting, MeetingDetail, Segment } from '../types';
import { speakingTime } from '../speakingTime';
import { toasts } from '../ui.svelte';
import TranscriptTab from '../../routes/meeting/TranscriptTab.svelte';

// Speaking time per speaker on the meeting page (issue #1031). Made-up data only.

let nextId = 1;
function seg(speaker: string, t0: number | null, t1: number | null, o: Partial<Segment> = {}): Segment {
  const id = nextId++;
  return {
    id, meeting_id: 'synthetic-meeting', seq: id, ts: '2026-01-01T00:00:00Z', t0, t1,
    channel: speaker === 'Moi' ? 'me' : 'them', speaker, text: `Phrase inventée ${id}`, private: false,
    is_echo: false, request_id: null, original_text: null, ...o,
  };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const byLabel = (r: ReturnType<typeof speakingTime>) => Object.fromEntries(r.speakers.map((s) => [s.label, s.seconds]));

describe('speakingTime', () => {
  it('adds up: the speakers’ times make the total, their percentages 100', () => {
    const r = speakingTime([seg('Moi', 0, 10), seg('Eux-1', 10, 20), seg('Eux-2', 20, 30), seg('Moi', 40, 45)]);
    expect(r.total).toBe(35);
    expect(sum(r.speakers.map((s) => s.seconds))).toBe(r.total);
    expect(sum(r.speakers.map((s) => s.share))).toBeCloseTo(1);
    expect(sum(r.speakers.map((s) => s.percent))).toBe(100);
    // Longest first.
    expect(r.speakers.map((s) => s.label)).toEqual(['Moi', 'Eux-1', 'Eux-2']);
    expect(r.speakers[0].percent).toBe(43);
  });

  it('shows whole percentages that still add up to 100 (three equal shares)', () => {
    const r = speakingTime([seg('Moi', 0, 10), seg('Eux-1', 10, 20), seg('Eux-2', 20, 30)]);
    expect(r.speakers.map((s) => s.percent).sort()).toEqual([33, 33, 34]);
  });

  it('leaves out asides, echoes and sentences without times', () => {
    const r = speakingTime([
      seg('Moi', 0, 10),
      seg('Moi', 10, 40, { private: true }),
      seg('Moi', 41, 43, { is_echo: true }),
      seg('Eux', 50, 60),
      seg('Eux', null, null),
      seg('Eux', 70, 70),
    ]);
    expect(byLabel(r)).toEqual({ Moi: 10, Eux: 10 });
    expect(r.total).toBe(20);
  });

  it('splits a moment when two speakers talk at once, and counts one speaker’s overlapping sentences once', () => {
    const r = speakingTime([seg('Moi', 0, 10), seg('Eux-1', 6, 12), seg('Moi', 8, 9)]);
    // 0–6 Moi, 6–10 both (2 s each), 10–12 Eux-1.
    expect(byLabel(r)).toEqual({ Moi: 8, 'Eux-1': 4 });
    // The time when someone speaks, not the sum of the sentences' lengths.
    expect(r.total).toBe(12);
  });

  it('before the speakers are told apart: « Moi » against the others', () => {
    const r = speakingTime([seg('Moi', 0, 30), seg('Eux', 30, 40), seg('Eux', 50, 60)]);
    expect(r.speakers.map((s) => [s.label, s.percent])).toEqual([['Moi', 60], ['Eux', 40]]);
  });

  it('a deleted sentence changes the figures', () => {
    const list = [seg('Moi', 0, 10), seg('Eux-1', 10, 20), seg('Eux-1', 20, 40)];
    expect(byLabel(speakingTime(list))).toEqual({ Moi: 10, 'Eux-1': 30 });
    expect(byLabel(speakingTime(list.slice(0, 2)))).toEqual({ Moi: 10, 'Eux-1': 10 });
  });

  it('is empty without any timed sentence', () => {
    expect(speakingTime([])).toEqual({ total: 0, speakers: [] });
    expect(speakingTime([seg('Moi', 0, 5, { private: true })])).toEqual({ total: 0, speakers: [] });
  });
});

// On the meeting page, in the transcript tab.
const meeting: Meeting = {
  id: 'synthetic-meeting', title: 'Synthetic meeting', title_source: 'user',
  started_at: '2026-01-01T00:00:00Z', ended_at: '2026-01-01T00:30:00Z', status: 'done', confidential: false,
  agent_provider: null, correlation: 'off', call_app: null, project_id: null,
};

const backend = vi.hoisted(() => ({
  transcript: [] as Segment[],
  handlers: new Map<string, (p: unknown) => void>(),
  renamed: [] as [string, string][],
}));
vi.mock('../api', () => ({
  api: {
    getTranscript: async (_id: string, withPrivate: boolean) => backend.transcript.filter((s) => withPrivate || !s.private).map((s) => ({ ...s })),
    listExtracts: async () => [],
    renameSpeaker: async (_id: string, label: string, name: string) => {
      backend.renamed.push([label, name]);
      return null;
    },
  },
  onEvent: (name: string, fn: (p: unknown) => void) => {
    backend.handlers.set(name, fn);
    return () => backend.handlers.delete(name);
  },
  onResync: () => () => {},
}));

let component: ReturnType<typeof mount> | undefined;
let target: HTMLElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  backend.handlers.clear();
  backend.renamed = [];
  toasts.list.length = 0;
});
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  target?.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  flushSync();
  for (let i = 0; i < 6; i++) await tick();
}

async function open(m: Meeting = meeting) {
  target = document.createElement('div');
  document.body.appendChild(target);
  const detail: MeetingDetail = $state({ meeting: m, speakers: [], requests: [], report: null, report_versions: [], refs: [],
    notes: [], actions: [], decisions: [], drafts: [] });
  component = mount(TranscriptTab, { target, props: { detail } });
  await settle();
  return detail;
}

/** The speaking time section, as `[name, percent, duration]` rows. */
function rows(): string[][] {
  const section = target.querySelector('section.talk');
  if (!section) return [];
  return [...section.querySelectorAll('li')].map((li) => [...li.querySelectorAll('span:not(.dot)')].map((s) => s.textContent?.trim() ?? ''));
}
const heading = () => target.querySelector('#talk-title')?.textContent?.replace(/\s+/g, ' ').trim();

describe('speaking time in the transcript tab', () => {
  it('shows each speaker’s share and the total, asides left out', async () => {
    backend.transcript = [seg('Moi', 0, 30), seg('Eux-1', 30, 60), seg('Eux-2', 60, 120), seg('Moi', 120, 300, { private: true })];
    await open();
    expect(heading()).toBe('Temps de parole 2 min');
    expect(rows()).toEqual([['Intervenant 2', '50 %', '1 min'], ['Intervenant 1', '25 %', '30 s'], ['Moi', '25 %', '30 s']]);
    // Showing the asides does not count them.
    const toggle = target.querySelector<HTMLInputElement>('input[role="switch"]')!;
    toggle.click();
    await settle();
    expect(target.textContent).toContain('Phrase inventée');
    expect(rows()).toEqual([['Intervenant 2', '50 %', '1 min'], ['Intervenant 1', '25 %', '30 s'], ['Moi', '25 %', '30 s']]);
  });

  it('a renamed speaker keeps its share', async () => {
    backend.transcript = [seg('Moi', 0, 20), seg('Eux-1', 20, 80)];
    await open();
    target.querySelector<HTMLButtonElement>('#sp-btn-bar-Eux-1')!.click();
    await settle();
    const input = target.querySelector<HTMLInputElement>('#sp-edit')!;
    input.value = 'Ysaline Vardec';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(backend.renamed).toEqual([['Eux-1', 'Ysaline Vardec']]);
    expect(rows()).toEqual([['Ysaline Vardec', '75 %', '1 min'], ['Moi', '25 %', '20 s']]);
  });

  it('a deleted sentence changes the figures', async () => {
    const gone = seg('Eux-1', 20, 80);
    backend.transcript = [seg('Moi', 0, 20), gone, seg('Eux-1', 80, 100)];
    await open();
    expect(rows()[0]).toEqual(['Intervenant 1', '80 %', '1 min 20 s']);
    backend.handlers.get('steno://segment_deleted')!({ meeting_id: meeting.id, id: gone.id });
    await settle();
    expect(rows()).toEqual([['Intervenant 1', '50 %', '20 s'], ['Moi', '50 %', '20 s']]);
  });

  it('« Moi » against the others until the speakers are told apart, then each speaker', async () => {
    const them = [seg('Eux', 20, 50), seg('Eux', 50, 60)];
    backend.transcript = [seg('Moi', 0, 20), ...them];
    const detail = await open({ ...meeting, status: 'ended', ended_at: null });
    expect(rows()).toEqual([['Eux', '67 %', '40 s'], ['Moi', '33 %', '20 s']]);
    expect(target.querySelector('section.talk')?.textContent).toContain('« Eux » regroupe les autres participants');

    // The end-of-meeting diarization gives each sentence its speaker; the meeting is then done.
    backend.transcript = backend.transcript.map((s) => (s.id === them[0].id ? { ...s, speaker: 'Eux-1' } : s.id === them[1].id ? { ...s, speaker: 'Eux-2' } : s));
    detail.meeting = { ...detail.meeting, status: 'done' };
    await settle();
    expect(rows()).toEqual([['Intervenant 1', '50 %', '30 s'], ['Moi', '33 %', '20 s'], ['Intervenant 2', '17 %', '10 s']]);
    expect(target.querySelector('section.talk')?.textContent).not.toContain('« Eux » regroupe');
  });

  it('is not shown without any timed sentence', async () => {
    backend.transcript = [seg('Moi', null, null)];
    await open();
    expect(target.querySelector('section.talk')).toBeNull();
  });
});
