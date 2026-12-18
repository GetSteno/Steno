// The app is quitting (⌘Q, the menu bar's « Quitter Sténo », a restart after an update): the main
// window writes what was typed in its open notes at once, then tells the app, which waits for that
// answer, a short while at most, before it exits (#1124).
import { api, onEvent } from './api';
import { saveOpenNotes } from './memos';

export function initSaveOnQuit(): () => void {
  return onEvent('steno://quitting', () => {
    // A failed write was already shown; the app is told either way, so that it does not wait for nothing.
    void saveOpenNotes().finally(() => api.notesSaved().catch(() => {}));
  });
}
