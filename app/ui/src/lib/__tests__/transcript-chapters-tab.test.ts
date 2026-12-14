// The Transcript tab with chapters and suggested extracts (#1030): a table of contents and a
// heading at each chapter, and suggestions the user keeps or dismisses (nothing saved before).
// Invented data only.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chapter, Extract, ExtractSuggestion, Meeting, MeetingDetail, Segment } from '../types';
import { toasts } from '../ui.svelte';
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
const segments = [seg(1, 5, 'Bonjour à tous.'), seg(2, 70, 'La forge est prête.'), seg(3, 130, 'On livre les parapluies lundi.')];
const chapters: Chapter[] = [
  { id: 1, meeting_id: meeting.id, segment_id: 1, ts: meeting.started_at, t0: 5, title: 'Accueil' },
  { id: 2, meeting_id: meeting.id, segment_id: 3, ts: meeting.started_at, t0: 130, title: 'Livraison des parapluies' },
];
const suggestion = (id: number, title: string, s: Segment): ExtractSuggestion => ({
  id, meeting_id: meeting.id, title, t0: s.t0, t1: s.t1,
  sentences: [{ segment_id: s.id, ts: s.ts, t0: s.t0, t1: s.t1, speaker: s.speaker, display_name: null, text: s.text }],
});

const backend = vi.hoisted(() => ({
  suggestions: [] as ExtractSuggestion[],
  extracts: [] as Extract[],
  kept: [] as number[],
  dismissed: [] as number[],
}));
vi.mock('../api', () => ({
  api: {
    getTranscript: async () => segments,
    getMeeting: async () => ({ speakers: [], requests: [] }),
    listProjects: async () => [],
    suggestProject: async () => null,
    listExtracts: async () => backend.extracts,
    listChapters: async () => chapters,
    listExtractSuggestions: async () => backend.suggestions,
    keepExtractSuggestion: async (id: number) => {
      const x = backend.suggestions.find((y) => y.id === id)!;
      backend.kept.push(id);
      backend.suggestions = backend.suggestions.filter((y) => y.id !== id);
      const e: Extract = {
        id: 9, meeting_id: meeting.id, meeting_title: meeting.title, meeting_started_at: meeting.started_at, project_id: null,
        t0: x.t0, t1: x.t1, title: x.title, created_at: meeting.started_at, updated_at: meeting.started_at, sentences: x.sentences,
      };
      backend.extracts = [e];
      return e;
    },
    dismissExtractSuggestion: async (id: number) => {
      backend.dismissed.push(id);
      backend.suggestions = backend.suggestions.filter((y) => y.id !== id);
      return null;
    },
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
  backend.suggestions = [suggestion(4, 'Livrer lundi', segments[2]), suggestion(5, 'Préparer la forge', segments[1])];
  backend.extracts = [];
  backend.kept = [];
  backend.dismissed = [];
});
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  target?.remove();
  toasts.list = [];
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

async function open() {
  target = document.createElement('div');
  document.body.appendChild(target);
  const detail: MeetingDetail = { meeting, speakers: [], requests: [], report: null, report_versions: [], refs: [],
    notes: [], actions: [], decisions: [], drafts: [] };
  component = mount(TranscriptTab, { target, props: { detail } });
  await settle();
  expect(target.textContent).toContain('Bonjour à tous.');
}

const button = (text: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

describe('chapters in the Transcript tab', () => {
  it('lists the chapters and heads each one in the transcript', async () => {
    await open();
    const toc = target.querySelector('nav.toc')!;
    expect(toc).not.toBeNull();
    expect([...toc.querySelectorAll('button.toc-item')].map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '0:05 Accueil',
      '2:10 Livraison des parapluies',
    ]);
    const items = [...target.querySelectorAll('li.chapter, li.seg')].map((li) => li.classList.contains('chapter') ? `# ${li.textContent?.trim()}` : 'seg');
    expect(items).toEqual(['# Accueil', 'seg', 'seg', '# Livraison des parapluies', 'seg']);
  });

  it('keeps or dismisses a suggestion only when asked', async () => {
    await open();
    expect(target.textContent).toContain('Extraits suggérés');
    expect(target.querySelectorAll('li.suggestion')).toHaveLength(2);
    expect(backend.kept).toEqual([]);

    target.querySelector<HTMLButtonElement>('li[data-suggestion="4"] button.primary')!.click();
    await settle();
    expect(backend.kept).toEqual([4]);
    expect(toasts.list.map((t) => t.text)).toContain('Extrait enregistré : Livrer lundi');
    expect(target.querySelectorAll('li.suggestion')).toHaveLength(1);

    button('Écarter')!.click();
    await settle();
    expect(backend.dismissed).toEqual([5]);
    expect(target.textContent).not.toContain('Extraits suggérés');
    expect(backend.kept, 'dismissing saves nothing').toEqual([4]);
  });
});
