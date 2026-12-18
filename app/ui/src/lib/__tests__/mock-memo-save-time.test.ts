// The fake backend saves a 1 MiB note while the user types (#1148): a save does not read the
// note's references with the full scanner unless one of its targets could be confidential, so
// the note performance specs measure the editor, not the fake backend. Counted, not timed: a
// time limit flakes on a slow runner.
import { describe, expect, it } from 'vitest';
import { createMockBackend } from '../mock';

type Helpers = {
  seedMemos(n: number, opts?: { bigBytes?: number }): { bigId: number | null };
  invokeNow(cmd: string, args?: Record<string, unknown>): unknown;
  memoBody(id: number): string;
  resetCounts(): void;
  referenceChars(): number;
};
const helpers = () => (window as unknown as { __stenoMock: Helpers }).__stenoMock;

describe('mock update_memo on a 1 MiB note', () => {
  it('never scans the whole body when no target it cites can be confidential, and does when one can', () => {
    createMockBackend();
    const h = helpers();
    // The big note cites the public note 2 every 40 sentences.
    const id = h.seedMemos(20, { bigBytes: 1_040_000 }).bigId!;
    let body = h.memoBody(id);
    const save = (n: number) => {
      const t = performance.now();
      for (let i = 0; i < n; i++) {
        body = i % 2 ? `${body}x` : `x${body}`;
        h.invokeNow('update_memo', { id, body });
      }
      return (performance.now() - t) / n;
    };
    h.resetCounts();
    const each = save(12);
    console.info(`[mock 1 MiB save] ${each.toFixed(1)} ms each`);
    expect(h.referenceChars()).toBe(0);
    expect(h.memoBody(id)).toBe(body);

    // Note 2 turns confidential: the spread reads every note, the big one too, which becomes
    // confidential; its saves now read its references, as the core keeps them.
    h.resetCounts();
    h.invokeNow('update_memo', { id: 2, confidential: true });
    expect(h.referenceChars()).toBeGreaterThanOrEqual(body.length);
    expect((h.invokeNow('get_memo', { id }) as { confidential: boolean }).confidential).toBe(true);
    h.resetCounts();
    save(2);
    // Each save reads its whole body (one character shorter for the first).
    expect(h.referenceChars()).toBe(2 * body.length - 1);
  });
});
