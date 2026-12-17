// The text typed in the home's capture field (« Écrire une note… ») and not yet saved. Kept here,
// outside the page, so that leaving « Aujourd’hui » (« Démarrer l’écoute » moves to « En direct »)
// does not lose it: it is back when the user returns. In memory only, like any field being typed:
// it becomes a note only when the user presses Enter, and Escape clears it.
export const homeDraft = $state({ text: '' });
