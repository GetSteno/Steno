// Speaking time per speaker (issue #1031), computed in the interface from the transcript it
// already shows: never stored, never sent anywhere, so it follows a renamed speaker (the share is
// kept by label, the name is only how it is shown), a deleted sentence and a re-transcription.
//
// How it is counted:
// - a sentence counts from `t0` to `t1` (seconds on the transcript's timeline); one without both
//   times, or with `t1 <= t0`, is left out;
// - asides (`private`) and echoes (`is_echo`: the call's sound picked up by the microphone) are
//   left out;
// - sentences are grouped by speaker label (`Moi`, `Eux` until the speakers are told apart at the
//   end of the meeting, then `Eux-1`, `Eux-2`…);
// - overlaps: one speaker's own overlapping sentences count once (the union of their times), and a
//   moment when several speakers talk at once is split equally between them. So the shares add up
//   to the total, and the total is the time when at least one person was speaking (silences are
//   not counted).

import type { Segment } from './types';

export type SpeakerTime = {
  /** Speaker label of the sentences (`Moi`, `Eux`, `Eux-2`…). */
  label: string;
  /** Speaking time, in seconds (not rounded). */
  seconds: number;
  /** Share of the total, 0–1 (not rounded). */
  share: number;
  /** Whole percentage to show: the speakers' percentages add up to exactly 100. */
  percent: number;
};

export type SpeakingTime = {
  /** Time when at least one person was speaking, in seconds: the sum of the speakers' times. */
  total: number;
  /** Longest speaking time first. */
  speakers: SpeakerTime[];
};

type Timed = Pick<Segment, 't0' | 't1' | 'speaker' | 'private' | 'is_echo'>;

/** Whether a sentence counts in the speaking time (see above). */
export function counted(s: Timed): s is Timed & { t0: number; t1: number } {
  return !s.private && !s.is_echo && s.t0 != null && s.t1 != null && Number.isFinite(s.t0) && Number.isFinite(s.t1) && s.t1 > s.t0;
}

export function speakingTime(segments: readonly Timed[]): SpeakingTime {
  // Sweep over the sentences' starts and ends: between two consecutive instants, the speakers
  // with a sentence going on share that stretch equally.
  const events: { at: number; label: string; delta: 1 | -1 }[] = [];
  for (const s of segments) {
    if (!counted(s)) continue;
    events.push({ at: s.t0, label: s.speaker, delta: 1 }, { at: s.t1, label: s.speaker, delta: -1 });
  }
  events.sort((a, b) => a.at - b.at);

  const seconds = new Map<string, number>();
  const open = new Map<string, number>();
  let prev = 0;
  for (const e of events) {
    const span = e.at - prev;
    if (span > 0 && open.size) {
      for (const label of open.keys()) seconds.set(label, (seconds.get(label) ?? 0) + span / open.size);
    }
    prev = e.at;
    const n = (open.get(e.label) ?? 0) + e.delta;
    if (n > 0) open.set(e.label, n);
    else open.delete(e.label);
  }

  const total = [...seconds.values()].reduce((a, b) => a + b, 0);
  const speakers = [...seconds]
    .map(([label, s]) => ({ label, seconds: s, share: total ? s / total : 0, percent: 0 }))
    .sort((a, b) => b.seconds - a.seconds || a.label.localeCompare(b.label));
  for (const [i, p] of percentages(speakers.map((s) => s.share)).entries()) speakers[i].percent = p;
  return { total, speakers };
}

/**
 * Whole percentages that add up to exactly 100 (largest remainder): rounding each share on its
 * own could show 33 + 33 + 33.
 */
function percentages(shares: number[]): number[] {
  if (!shares.length) return [];
  const raw = shares.map((s) => s * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]++;
    left--;
  }
  return out;
}
