// The save queue of a tag field (`MeetingTags`, `MemoTags`): each change saved at once, in order,
// and shown until the owner is read again with it.
import { toastError } from './ui.svelte';

export class TagSaves {
  /** What was just saved, shown until the owner is read again with it; `null`: its tags as read. */
  pending = $state<string[] | null>(null);
  private saving = 0;
  // A tag added right after another one never overtakes it.
  private queue: Promise<unknown> = Promise.resolve();

  /** `write` saves the tags and answers them as saved. */
  constructor(private readonly write: (tags: string[]) => Promise<string[]>) {}

  /**
   * The owner was read again: its tags show, unless a save is on its way (its answer is newer than
   * what was read).
   */
  reread(): void {
    if (!this.saving) this.pending = null;
  }

  /** Saves `next`, after the saves queued; `shown` comes back if it fails (reported). */
  save(next: string[], shown: string[]): void {
    this.pending = next;
    this.saving++;
    this.queue = this.queue.then(async () => {
      try {
        this.pending = await this.write(next);
      } catch (e) {
        this.pending = shown;
        toastError(e);
      } finally {
        this.saving--;
      }
    });
  }
}
