// The fake backend saves a 1 MiB note while the user types (#1148): its own work stays a few
// milliseconds, so the note performance specs measure the editor, not the fake backend.
import { describe, expect, it } from 'vitest';
import { createMockBackend } from '../mock';

type Helpers = {
  seedMemos(n: number, opts?: { bigBytes?: number }): { bigId: number | null };
  invokeNow(cmd: string, args?: Record<string, unknown>): unknown;
  memoBody(id: number): string;
};
const helpers = () => (window as unknown as { __stenoMock: Helpers }).__stenoMock;

describe('mock update_memo on a 1 MiB note', () => {
  it('stays a few milliseconds per save, typed at its start or at its end', () => {
    createMockBackend();
    const h = helpers();
    const { bigId } = h.seedMemos(200, { bigBytes: 1_040_000 });
    const id = bigId!;
    let body = h.memoBody(id);
    const times: number[] = [];
    for (let i = 0; i < 12; i++) {
      body = i % 2 ? `${body}x` : `x${body}`;
      const t = performance.now();
      h.invokeNow('update_memo', { id, body });
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    // The median (about 1 ms here; reading the note's references, which a save must not do, takes
    // 15 ms or more), with room for a busy machine.
    expect(times[6], String(times)).toBeLessThan(8);
    expect(h.memoBody(id)).toBe(body);
  });
});
