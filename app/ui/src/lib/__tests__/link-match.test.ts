// The TypeScript port of the core's reference match (`crates/steno-core/src/core/link_match.rs`,
// `text::normalize`): the same vectors as the Rust tests, and the local narrowing of the `[[` menu.
import { describe, expect, it } from 'vitest';
import { linkKey, linkScore, narrowTargets } from '../editor/linkMatch';
import type { LinkTarget } from '../types';

const score = (q: string, title: string) => linkScore(q, linkKey(title));

const target = (over: Partial<LinkTarget> & Pick<LinkTarget, 'kind' | 'target' | 'title'>): LinkTarget => ({
  date: null,
  meeting: null,
  project_id: null,
  project: null,
  confidential: false,
  ...over,
});

describe('linkKey', () => {
  it('normalizes as text::normalize does', () => {
    expect(linkKey('L’ordre du jour – ms-booking')).toBe('l ordre du jour ms-booking');
    // `text.rs`, `normalisation`.
    expect(linkKey('Sténo, cherche l’erreur sur MS-Booking !')).toBe('steno cherche l erreur sur ms-booking');
    expect(linkKey('Vérifie ça — tout de suite.')).toBe('verifie ca tout de suite');
    expect(linkKey('  -  ')).toBe('');
    expect(linkKey('Œuvre et Ægis')).toBe('oeuvre et aegis');
    expect(linkKey('_brouillon- APP-1234')).toBe('brouillon app-1234');
    // Lowercased letter by letter: no final sigma.
    expect(linkKey('ΣΟΦΟΣ')).toBe('σοφοσ');
  });
});

describe('linkScore', () => {
  it('word_prefix_case_and_accents', () => {
    expect(score('ines GAR', 'Inès Garnier')).toBe(0);
    expect(score('bud cyg', 'Point budget Cygne')).toBe(0);
    expect(score('cygne point', 'Point budget Cygne')).toBe(0);
    expect(score('get', 'Point budget')).toBeNull();
    expect(score('budget nova', 'Point budget Cygne')).toBeNull();
  });

  it('one_typo_is_tolerated', () => {
    expect(score('budjet', 'Point budget Cygne')).toBe(1);
    expect(score('bugdet', 'Point budget Cygne')).toBe(1);
    expect(score('budet', 'Point budget Cygne')).toBe(1);
    expect(score('buddget', 'Point budget Cygne')).toBe(1);
    expect(score('garnr', 'Inès Garnier')).toBe(1);
    expect(score('budjet cyg', 'Point budget Cygne')).toBe(1);
    expect(score('budgte cygen', 'Point budget Cygne')).toBeNull();
    expect(score('bjdjet', 'Point budget Cygne')).toBeNull();
    expect(score('bxd', 'Point bud')).toBeNull();
    expect(score('bud', 'Point bxd')).toBeNull();
  });

  it('empty_query_matches_everything', () => {
    expect(score('', 'Point budget Cygne')).toBe(0);
    expect(score('', 'x')).toBe(0);
    expect(score(' ,; ', '')).toBe(0);
    expect(score('a', '')).toBeNull();
  });

  it('one_edit_counts_swaps_of_neighbours_only', () => {
    // `one_edit` through a one-word key: a swap of neighbours, not of distant letters.
    expect(score('abdc', 'abcd')).toBe(1);
    expect(score('dbca', 'abcd')).toBeNull();
    expect(score('xabcd', 'abcd')).toBe(1);
    expect(score('abxxd', 'abcd')).toBeNull();
  });
});

describe('narrowTargets', () => {
  const a = target({ kind: 'meeting', target: 'm1', title: 'Point budget Cygne' });
  const b = target({ kind: 'meeting', target: 'm2', title: 'Budget Nova' });

  it('narrowing falls back to the core when it would be empty or unsound', () => {
    const found = [a, b];
    expect(narrowTargets({ query: 'budget', found, complete: true }, 'budget c')).toEqual([a]);
    // The core gave its limit: there may be more.
    expect(narrowTargets({ query: 'budget', found, complete: false }, 'budget c')).toBeNull();
    // A word reaching 4 characters may now match with a typo, which the shorter one could not.
    expect(narrowTargets({ query: 'bud', found, complete: true }, 'budg')).toBeNull();
    // Nothing left: the core is asked (it may offer what the list did not hold).
    expect(narrowTargets({ query: 'budget', found, complete: true }, 'budgetx')).toBeNull();
    // A deletion widens the query.
    expect(narrowTargets({ query: 'budget', found, complete: true }, 'budge')).toBeNull();
  });

  it('keeps the core order, and asks again when a rank would change', () => {
    const c = target({ kind: 'note', target: '3', title: 'Budget Cygne 2026' });
    expect(narrowTargets({ query: 'budget', found: [c, a, b], complete: true }, 'budget cyg')).toEqual([c, a]);
    // « budgte » is a typo: a and b fall behind any exact match, an order only the core knows.
    expect(narrowTargets({ query: 'budg', found: [a, b], complete: true }, 'budgte')).toBeNull();
  });

  it('asks again when a target may match through what the menu cannot see', () => {
    // A person matches by any spelling merged into them; an untitled note by its date in both languages.
    const ines = target({ kind: 'person', target: 'ines-garnier', title: 'Inès Garnier' });
    const lea = target({ kind: 'person', target: 'lea-morel', title: 'Léa Morel' });
    expect(narrowTargets({ query: '', found: [ines, lea], complete: true }, 'ine')).toBeNull();
    expect(narrowTargets({ query: '', found: [ines], complete: true }, 'ine')).toEqual([ines]);
    const dated = target({ kind: 'note', target: '4', title: 'Note du 15/12/2026 10:30' });
    expect(narrowTargets({ query: 'note', found: [dated, a], complete: true }, 'note of')).toBeNull();
  });

  it('only narrows a query that extends the one the core answered', () => {
    expect(narrowTargets({ query: 'budget', found: [a, b], complete: true }, 'budget')).toEqual([a, b]);
    expect(narrowTargets({ query: 'budget', found: [a, b], complete: true }, 'nova')).toBeNull();
    // A dash at the end of a word is dropped, then kept once the word goes on.
    const booking = target({ kind: 'project', target: '5', title: 'Booking-Cygne' });
    expect(narrowTargets({ query: 'booking-', found: [booking, b], complete: true }, 'booking-c')).toEqual([booking]);
    expect(narrowTargets({ query: 'budget ', found: [a, b], complete: true }, 'budget nov')).toEqual([b]);
  });
});
