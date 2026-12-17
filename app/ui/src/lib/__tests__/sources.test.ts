// Where a decision or an action of a summary comes from (#1099): matching the summary's decisions to
// the meeting's decision rows, and the address of the transcript at the source sentences.
import { describe, expect, it } from 'vitest';
import type { Decision } from '../types';
import { decisionItems, decisionKey, hasSource, matchDecisions, sourceQuery, sourceRoute } from '../sources';

const row = (text: string, id = 1): Decision => ({ id, meeting_id: 'm1', text, created_at: '2026-11-24T10:00:00Z' });

describe('summary sources', () => {
  it('compares decisions without case, spacing or inline emphasis', () => {
    expect(decisionKey('Le batch passe en **pagination par 500**,  avec reprise.')).toBe(decisionKey('le batch passe en pagination par 500, avec reprise.'));
    expect(decisionKey('Garder `ms-booking` en _Java_')).toBe('garder ms-booking en java');
    expect(decisionKey('Garder Postgres')).not.toBe(decisionKey('Garder Postgres 16'));
  });

  it('reads the items of a flat list, and nothing else', () => {
    expect(decisionItems('- Un\n- **Deux**\n')).toEqual(['Un', '**Deux**']);
    expect(decisionItems('1. Un\n2) Deux')).toEqual(['Un', 'Deux']);
    expect(decisionItems('* Un\n\n+ Deux')).toEqual(['Un', 'Deux']);
    expect(decisionItems('- Un\n  - sous-point')).toBeNull();
    expect(decisionItems('Aucune décision.')).toBeNull();
    expect(decisionItems('- Un\nsuite du paragraphe')).toBeNull();
    expect(decisionItems('| a | b |\n|---|---|')).toBeNull();
    expect(decisionItems('')).toBeNull();
    expect(decisionItems('- # Titre\n- Deux')).toBeNull();
    expect(decisionItems('- > Citation')).toBeNull();
    expect(decisionItems('- - Imbriqué')).toBeNull();
    expect(decisionItems('- 1. Imbriqué')).toBeNull();
  });

  it('matches each item to the first row left with the same text, never a reworded one', () => {
    expect(matchDecisions(['Garder Postgres', 'Garder Postgres', 'Passer à SQLite (remplace : …)'], [row('garder postgres')]).map((d) => d?.id ?? null)).toEqual([1, null, null]);
    expect(matchDecisions(['B', 'A'], [row('A', 1), row('B', 2)]).map((d) => d?.id ?? null)).toEqual([2, 1]);
  });

  it('opens the transcript at the first source sentence, all of them highlighted', () => {
    const s = { segment_ids: [3, 4], t0: 1, t1: 2 };
    expect(sourceRoute('m1', s)).toBe('/meetings/m1?tab=transcript&segment=3&sources=3,4');
    expect(sourceQuery(s)).toEqual({ tab: 'transcript', segment: '3', sources: '3,4', request: null });
  });

  it('a source without sentences is no source', () => {
    expect(hasSource(undefined)).toBe(false);
    expect(hasSource(null)).toBe(false);
    expect(hasSource({ segment_ids: [], t0: null, t1: null })).toBe(false);
    expect(hasSource({ segment_ids: [5], t0: null, t1: null })).toBe(true);
  });
});
