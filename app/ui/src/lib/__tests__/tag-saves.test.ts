// The save queue shared by the tags of meetings and notes (`tagSaves.svelte.ts`).
import { describe, expect, it } from 'vitest';
import { TagSaves } from '../tagSaves.svelte';
import { toasts } from '../ui.svelte';

const later = <T>() => {
  let done: (v: T) => void = () => {};
  let fail: (e: unknown) => void = () => {};
  const p = new Promise<T>((r, j) => ((done = r), (fail = j)));
  return { p, done, fail };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('TagSaves', () => {
  it('shows a save at once, keeps it while the owner is read again before the answer, then shows the answer', async () => {
    const answer = later<string[]>();
    const saves = new TagSaves(() => answer.p);
    saves.save(['budget'], []);
    expect(saves.pending).toEqual(['budget']);
    // The owner read again (another event) while the save is on its way: the save stays shown.
    saves.reread();
    expect(saves.pending).toEqual(['budget']);
    answer.done(['Budget']);
    await flush();
    expect(saves.pending).toEqual(['Budget']);
    // Read again with it: its tags as read show.
    saves.reread();
    expect(saves.pending).toBeNull();
  });

  it('writes in order, and a failure brings back what was shown and is reported', async () => {
    const calls: string[][] = [];
    const first = later<string[]>();
    const saves = new TagSaves((tags) => {
      calls.push(tags);
      return calls.length === 1 ? first.p : Promise.reject('trop d’étiquettes sur une note (plus de 30)');
    });
    toasts.list = [];
    saves.save(['a'], []);
    saves.save(['a', 'b'], ['a']);
    await flush();
    expect(calls).toEqual([['a']]);
    first.done(['a']);
    await flush();
    await flush();
    expect(calls).toEqual([['a'], ['a', 'b']]);
    expect(saves.pending).toEqual(['a']);
    expect(toasts.list.map((x) => x.text)).toContain('trop d’étiquettes sur une note (plus de 30)');
  });
});
