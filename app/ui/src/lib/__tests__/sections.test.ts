import { describe, expect, it } from 'vitest';
import { ALL_SECTIONS, MAIN_SECTIONS } from '../sections';
import { memoTags } from '../tags';
import { memoLabel } from '../memos';
import type { MemoSummary } from '../types';

describe('main sections', () => {
  it('puts the home and the notes first, in the ⌘1–⌘7 order', () => {
    expect(MAIN_SECTIONS.map((s) => s.id)).toEqual(['today', 'notes', 'meetings', 'projects', 'actions', 'live', 'settings']);
    expect(MAIN_SECTIONS[0]).toMatchObject({ id: 'today', path: '/today' });
    expect(MAIN_SECTIONS[1]).toMatchObject({ id: 'notes', path: '/notes', icon: 'notes' });
    expect(ALL_SECTIONS.map((s) => s.id)).toContain('search');
  });
});

describe('memoTags', () => {
  it('keeps only the tags some note carries', () => {
    const list = [
      { tag: 'budget', meetings: 2, memos: 0 },
      { tag: 'idée', meetings: 0, memos: 1 },
      { tag: 'both', meetings: 1, memos: 3 },
    ];
    expect(memoTags(list).map((x) => x.tag)).toEqual(['idée', 'both']);
    expect(memoTags(null)).toEqual([]);
  });
});

describe('memoLabel', () => {
  const memo = (p: Partial<MemoSummary>): MemoSummary => ({
    id: 1, title: '', first_line: '', excerpt: '', project_id: null, confidential: false, source: 'typed', tags: [],
    created_at: '2026-12-10T09:00:00Z', updated_at: '2026-12-10T09:00:00Z', revision: 1, ...p,
  });
  it('is the title, else the first line, else the date', () => {
    expect(memoLabel(memo({ title: 'Courses' }), 'fr')).toBe('Courses');
    expect(memoLabel(memo({ first_line: 'À dire à Inès', excerpt: 'suite' }), 'fr')).toBe('À dire à Inès');
    expect(memoLabel(memo({}), 'en')).toMatch(/2026/);
  });
});
