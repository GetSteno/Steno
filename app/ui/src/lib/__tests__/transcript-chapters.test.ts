// Chapters and suggested extracts (#1030): the printed transcript carries the table of contents
// and the chapter headings, never an aside; the fake backend keeps a suggestion only when asked,
// and a confidential meeting has none. Invented data only.
import { describe, expect, it } from 'vitest';
import { transcriptHtml } from '../exporting';
import { createMockBackend } from '../mock';
import type { Chapter, Extract, ExtractSuggestion, MeetingSummary, Segment } from '../types';

const seg = (id: number, t0: number, speaker: string, text: string, extra: Partial<Segment> = {}): Segment => ({
  id,
  meeting_id: 'atelier-lutins',
  seq: id,
  ts: '2026-11-24T10:00:00+01:00',
  t0,
  t1: t0 + 3,
  channel: 'them',
  speaker,
  text,
  private: false,
  is_echo: false,
  request_id: null,
  original_text: null,
  ...extra,
});
const chapter = (id: number, segment_id: number, t0: number, title: string): Chapter => ({
  id,
  meeting_id: 'atelier-lutins',
  segment_id,
  ts: '2026-11-24T10:00:00+01:00',
  t0,
  title,
});

describe('printed transcript', () => {
  const segments = [
    seg(1, 0, 'Eux-1', 'Bonjour à tous.'),
    seg(2, 5, 'Eux-1', 'On commence par la forge.'),
    seg(3, 9, 'Moi', 'Je reviens dans deux minutes.', { private: true }),
    seg(4, 70, 'Eux-2', 'Le parapluie est <prêt>.'),
  ];
  const html = transcriptHtml('Atelier des lutins', '24 nov.', segments, [chapter(1, 1, 0, 'Accueil'), chapter(2, 4, 70, 'Parapluie & licorne')], (l) => (l === 'Eux-1' ? 'Paulette' : l), {
    chapters: 'Chapitres',
    transcript: 'Transcription',
  });

  it('lists the chapters, then heads each one in the transcript', () => {
    expect(html).toContain('<h2>Chapitres</h2><ol><li>0:00 — Accueil</li><li>1:10 — Parapluie &amp; licorne</li></ol>');
    expect(html.indexOf('<h3>Accueil</h3>')).toBeLessThan(html.indexOf('Bonjour à tous.'));
    expect(html.indexOf('<h3>Parapluie &amp; licorne</h3>')).toBeLessThan(html.indexOf('Le parapluie'));
    // The speaker is written once per run of sentences.
    expect(html.match(/<strong>Paulette<\/strong>/g)).toHaveLength(1);
  });

  it('leaves the asides out and escapes the text', () => {
    expect(html).not.toContain('deux minutes');
    expect(html).toContain('Le parapluie est &lt;prêt&gt;.');
  });

  it('has no table of contents without chapters', () => {
    const plain = transcriptHtml('Atelier', '24 nov.', segments, [], (l) => l, { chapters: 'Chapitres', transcript: 'Transcription' });
    expect(plain).not.toContain('Chapitres');
    expect(plain).not.toContain('<h3>');
  });
});

describe('suggested extracts in the fake backend', () => {
  async function daily() {
    const b = createMockBackend();
    const list = await b.invoke<MeetingSummary[]>('list_meetings', { filter: {} });
    const withChapters = [];
    for (const m of list) {
      const c = await b.invoke<Chapter[]>('list_chapters', { meetingId: m.id });
      if (c.length) withChapters.push(m.id);
    }
    expect(withChapters.length).toBeGreaterThan(0);
    return { b, id: withChapters[0] };
  }

  it('points chapters to sentences of the transcript, never to an aside', async () => {
    const { b, id } = await daily();
    const chapters = await b.invoke<Chapter[]>('list_chapters', { meetingId: id });
    const segments = await b.invoke<Segment[]>('get_transcript', { id, includePrivate: true });
    for (const c of chapters) {
      const s = segments.find((x) => x.id === c.segment_id);
      expect(s).toBeDefined();
      expect(s!.private || s!.is_echo).toBe(false);
      expect(c.t0).toBe(s!.t0);
    }
  });

  it('saves nothing until the user keeps a suggestion', async () => {
    const { b, id } = await daily();
    const before = await b.invoke<Extract[]>('list_extracts', { meetingId: id });
    const [first, second] = await b.invoke<ExtractSuggestion[]>('list_extract_suggestions', { meetingId: id });
    expect(first.sentences.length).toBeGreaterThan(0);
    expect(await b.invoke<Extract[]>('list_extracts', { meetingId: id })).toHaveLength(before.length);

    const kept = await b.invoke<Extract>('keep_extract_suggestion', { id: first.id });
    expect(kept.title).toBe(first.title);
    expect(kept.sentences.map((s) => s.segment_id)).toEqual(first.sentences.map((s) => s.segment_id));
    expect(await b.invoke<Extract[]>('list_extracts', { meetingId: id })).toHaveLength(before.length + 1);

    await b.invoke('dismiss_extract_suggestion', { id: second.id });
    expect(await b.invoke<ExtractSuggestion[]>('list_extract_suggestions', { meetingId: id })).toEqual([]);
    expect(await b.invoke<Extract[]>('list_extracts', { meetingId: id })).toHaveLength(before.length + 1);
    await expect(b.invoke('keep_extract_suggestion', { id: first.id })).rejects.toMatch('introuvable');
  });

  it('drops the suggestions and the chapters when the meeting becomes confidential', async () => {
    const { b, id } = await daily();
    await b.invoke('set_confidential', { id, on: true });
    expect(await b.invoke<ExtractSuggestion[]>('list_extract_suggestions', { meetingId: id })).toEqual([]);
    expect(await b.invoke<Chapter[]>('list_chapters', { meetingId: id })).toEqual([]);
  });
});
