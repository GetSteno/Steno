// The Transcript tab opened at the sources of a decision or an action (#1099): every source sentence
// stays highlighted while the address names it, and the first one is scrolled to and focused.
// Invented data only.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Meeting, MeetingDetail, Segment } from '../types';
import TranscriptTab from '../../routes/meeting/TranscriptTab.svelte';

const meeting: Meeting = {
  id: 'atelier-lutins', title: 'Atelier des lutins', title_source: 'user',
  started_at: '2026-11-24T10:00:00Z', ended_at: '2026-11-24T10:30:00Z', status: 'done', confidential: false,
  agent_provider: null, correlation: 'off', call_app: null, project_id: null,
};
const seg = (id: number, t0: number, text: string): Segment => ({
  id, meeting_id: meeting.id, seq: id, ts: meeting.started_at, t0, t1: t0 + 3, channel: 'them', speaker: 'Eux-1',
  text, private: false, is_echo: false, request_id: null, original_text: null,
});
const segments = [
  seg(1, 5, 'Bonjour à tous.'),
  seg(2, 70, 'La forge est prête.'),
  seg(3, 130, 'On livre les parapluies lundi.'),
  seg(4, 140, 'Avec la reprise si la pluie tombe.'),
];

vi.mock('../api', () => ({
  api: {
    getTranscript: async () => segments,
    getMeeting: async () => ({ speakers: [], requests: [] }),
    listProjects: async () => [],
    suggestProject: async () => null,
    listExtracts: async () => [],
    listChapters: async () => [],
    listExtractSuggestions: async () => [],
  },
  onEvent: () => () => {},
  onResync: () => () => {},
}));

let component: ReturnType<typeof mount> | undefined;
let target: HTMLElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { value: () => {}, configurable: true });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: () => {}, configurable: true });
});
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  target?.remove();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

async function settle() {
  flushSync();
  for (let i = 0; i < 6; i++) await tick();
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
}

describe('source sentences in the Transcript tab', () => {
  it('highlights every source sentence and focuses the first', async () => {
    target = document.createElement('div');
    document.body.appendChild(target);
    const detail: MeetingDetail = { meeting, speakers: [], requests: [], report: null, report_versions: [], refs: [],
      notes: [], actions: [], decisions: [], drafts: [] };
    component = mount(TranscriptTab, { target, props: { detail, focusId: '3', sourceIds: '3,4' } });
    await settle();
    expect(target.textContent).toContain('On livre les parapluies lundi.');

    const sources = [...target.querySelectorAll<HTMLElement>('li.seg.source')];
    expect(sources.map((li) => li.dataset.segment)).toEqual(['3', '4']);
    expect(document.activeElement).toBe(sources[0]);
    expect(target.querySelector('li.seg[data-segment="2"]')!.classList.contains('source')).toBe(false);
  });
});
