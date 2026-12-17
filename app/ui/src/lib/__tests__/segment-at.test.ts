import { describe, expect, it } from 'vitest';
import { segmentAt } from '../segmentAt';

const segs = [
  { id: 1, ts: '2026-12-17T09:30:05+01:00' },
  { id: 2, ts: '2026-12-17T09:31:10+01:00' },
  { id: 3, ts: '2026-12-17T09:32:00+01:00' },
];

// A note's time points to the first sentence said at or after it.
describe('segmentAt', () => {
  it('returns the first sentence after the time', () => {
    expect(segmentAt(segs, '2026-12-17T09:31:00+01:00')).toBe(2);
  });

  it('returns the sentence said exactly at the time', () => {
    expect(segmentAt(segs, '2026-12-17T09:30:05+01:00')).toBe(1);
  });

  it('returns null after the last sentence', () => {
    expect(segmentAt(segs, '2026-12-17T09:32:01+01:00')).toBeNull();
  });

  it('returns null without sentences', () => {
    expect(segmentAt([], '2026-12-17T09:31:00+01:00')).toBeNull();
  });

  it('gives the same answer for unsorted input', () => {
    expect(segmentAt([segs[2], segs[0], segs[1]], '2026-12-17T09:31:00+01:00')).toBe(2);
  });

  it('compares instants, not text, across offsets', () => {
    expect(segmentAt(segs, '2026-12-17T08:31:00Z')).toBe(2);
  });

  it('returns null for an unreadable time', () => {
    expect(segmentAt(segs, 'nope')).toBeNull();
  });
});
