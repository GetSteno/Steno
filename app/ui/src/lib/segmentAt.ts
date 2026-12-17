import type { Segment } from './types';

/** The id of the first sentence said at or after `iso` (by `ts`), or null when there is none. */
export function segmentAt(segments: Pick<Segment, 'id' | 'ts'>[], iso: string): number | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  let best: { id: number; ts: number } | null = null;
  for (const s of segments) {
    const ts = Date.parse(s.ts);
    if (Number.isNaN(ts) || ts < at) continue;
    if (!best || ts < best.ts) best = { id: s.id, ts };
  }
  return best ? best.id : null;
}
