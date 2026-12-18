// The fake backend's search in notes, as the core's `fts_query`, `unicode61` and `parse_rfc3339`.
import { describe, expect, it } from 'vitest';
import { indexNote, rfc3339Seconds, searchNotes, searchPhrases } from '../mock-memo-search';

describe('searchPhrases (fts_query)', () => {
  it('reads each run of letters and digits as a phrase, - and _ inside one', () => {
    expect(searchPhrases('Café  « budget »')).toEqual([['cafe'], ['budget']]);
    expect(searchPhrases('ms-booking APP_12')).toEqual([['ms', 'booking'], ['app', '12']]);
    // FTS5 syntax is read as words, never as operators.
    expect(searchPhrases('a OR "b" NEAR(c)')).toEqual([['a'], ['or'], ['b'], ['near'], ['c']]);
  });

  it('has none for a query without a letter or a digit', () => {
    expect(searchPhrases('')).toBeNull();
    expect(searchPhrases(' -_- ?! ')).toBeNull();
  });
});

describe('searchNotes (MATCH and bm25)', () => {
  const notes = [indexNote('Verger', 'Le verger du quartier.'), indexNote('Potager', 'Les vergers et le potager.'), indexNote('', 'Rien ici.')];

  it('keeps the notes holding every phrase, a prefix of a word for the last word of each', () => {
    const found = (q: string) => searchNotes(notes, searchPhrases(q)!).map((h) => h.index);
    expect(found('verg')).toEqual([0, 1]);
    expect(found('erger')).toEqual([]);
    expect(found('verger potager')).toEqual([1]);
    // Words of a phrase follow each other; only the last is a prefix.
    expect(found('le-verg')).toEqual([0]);
    expect(found('les-verg')).toEqual([1]);
    expect(found('le-potag')).toEqual([1]);
    expect(found('l-verg')).toEqual([]);
  });

  it('scores higher the note where the word comes back more', () => {
    const [a, b] = searchNotes(notes, searchPhrases('verger')!);
    expect(a.score).toBeGreaterThan(b.score);
  });
});

describe('rfc3339Seconds (parse_rfc3339)', () => {
  it('reads an RFC 3339 date in whole seconds, any offset, T, t or a space', () => {
    const at = Date.UTC(2026, 11, 16, 22, 0, 0) / 1000;
    expect(rfc3339Seconds('2026-12-16T23:00:00+01:00')).toBe(at);
    expect(rfc3339Seconds('2026-12-16t22:00:00.999Z')).toBe(at);
    expect(rfc3339Seconds('2026-12-16 22:00:00z')).toBe(at);
    // A leap second is read as the second before.
    expect(rfc3339Seconds('2016-12-31T23:59:60Z')).toBe(Date.UTC(2016, 11, 31, 23, 59, 59) / 1000);
  });

  it('refuses a bare date, a time without an offset and anything else', () => {
    for (const s of ['2026-12-16', '2026-12-16T23:00:00', '2026-12-16T23:00Z', 'hier', '2026-12-16T23:00:00+01:00[Europe/Paris]'])
      expect(rfc3339Seconds(s), s).toBeNull();
  });
});
