import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The home's capture field draft (#1155): kept across the main window being destroyed and a
// restart, written after a pause in typing (never per key), capped, and never cleared silently.

const KEY = 'steno.home-draft';

/** The module as a newly opened window loads it (it reads the stored draft once). */
async function fresh() {
  vi.resetModules();
  const draft = await import('../homeDraft.svelte');
  const ui = await import('../ui.svelte');
  return { ...draft, ui };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('home draft', () => {
  it('is written after a pause in typing, not at each key, and comes back in a new window', async () => {
    const d = await fresh();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    for (const text of ['I', 'Id', 'Idé', 'Idée CYGNE']) {
      d.homeDraft.text = text;
      d.homeDraftTyped();
      vi.advanceTimersByTime(100);
    }
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(d.HOME_DRAFT_SAVE_AFTER_MS);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBe('Idée CYGNE');
    setItem.mockRestore();

    // The window destroyed, then created again (or the app restarted).
    const again = await fresh();
    expect(again.homeDraft.text).toBe('Idée CYGNE');
  });

  it('is written at once when the window hides, and when the app quits', async () => {
    const d = await fresh();
    d.homeDraft.text = 'Penser au budget';
    d.homeDraftTyped();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(localStorage.getItem(KEY)).toBe('Penser au budget');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    d.homeDraft.text = 'Penser au budget du jalon';
    d.homeDraftTyped();
    d.flushHomeDraft(); // what `steno://quitting` does
    expect(localStorage.getItem(KEY)).toBe('Penser au budget du jalon');
  });

  it('keeps at most 64 KiB, never half a character', async () => {
    const d = await fresh();
    d.homeDraft.text = 'a'.repeat(d.HOME_DRAFT_MAX_CHARS - 1) + '😀' + 'b'.repeat(100);
    d.homeDraftTyped();
    d.flushHomeDraft();
    const kept = localStorage.getItem(KEY) ?? '';
    expect(kept.length).toBe(d.HOME_DRAFT_MAX_CHARS - 1);
    expect(kept.endsWith('a')).toBe(true);
    // What is typed stays whole in the field.
    expect(d.homeDraft.text.length).toBe(d.HOME_DRAFT_MAX_CHARS + 101);
  });

  it('becomes nothing once sent: clearHomeDraft forgets it at once', async () => {
    const d = await fresh();
    d.homeDraft.text = 'Une note rapide';
    d.homeDraftTyped();
    d.clearHomeDraft();
    expect(d.homeDraft.text).toBe('');
    expect(localStorage.getItem(KEY)).toBeNull();
    vi.runAllTimers();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('Escape clears it with a toast that brings it back', async () => {
    const d = await fresh();
    d.homeDraft.text = 'Idée pour Paul';
    d.homeDraftTyped();
    d.discardHomeDraft();
    expect(d.homeDraft.text).toBe('');
    expect(localStorage.getItem(KEY)).toBeNull();
    const toast = d.ui.toasts.list.at(-1);
    expect(toast?.text).toBe('Draft cleared.'); // the test environment speaks English
    expect(toast?.action?.label).toBe('Restore the draft');
    d.ui.runToastAction(toast!.id);
    expect(d.homeDraft.text).toBe('Idée pour Paul');
    expect(localStorage.getItem(KEY)).toBe('Idée pour Paul');
  });

  it('brings it back before what was typed since, and says nothing for an empty draft', async () => {
    const d = await fresh();
    d.homeDraft.text = 'Première idée';
    d.discardHomeDraft();
    const toast = d.ui.toasts.list.at(-1)!;
    d.homeDraft.text = 'seconde';
    d.ui.runToastAction(toast.id);
    expect(d.homeDraft.text).toBe('Première idée seconde');

    const before = d.ui.toasts.list.length;
    d.homeDraft.text = '   ';
    d.discardHomeDraft();
    expect(d.homeDraft.text).toBe('');
    expect(d.ui.toasts.list.length).toBe(before);
  });
});
