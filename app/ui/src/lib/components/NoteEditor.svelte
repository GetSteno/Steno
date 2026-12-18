<script lang="ts">
  // The body of a note: the live-preview markdown editor (`lib/editor/`), with the formatting
  // shortcuts and the `/` menu. `value` is read once: later values come through `setValue`, so a
  // reload never moves the cursor of someone typing (the caller decides when to replace).
  // `onchange` carries no text: the caller reads it with `getValue()` when it needs it (a save),
  // never at every key, which would copy a large note each time.
  import { onMount, untrack } from 'svelte';
  import { Prec, type Text } from '@codemirror/state';
  import { keymap, type EditorView } from '@codemirror/view';
  import { onEvent, openExternal } from '../api';
  import { createNoteEditor, replaceDoc } from '../editor/noteEditor';
  import { formatKeymap } from '../editor/format';
  import { noteAutocomplete } from '../editor/completion';
  import { refreshReferences, references, updateTitles as updateTitlesIn, type ReferenceHost } from '../editor/references';

  let {
    value,
    label,
    placeholder,
    onchange,
    onblur,
    onview,
    references: referenceHost,
  }: {
    value: string;
    label: string;
    placeholder: string;
    onchange: () => void;
    onblur: () => void;
    onview?: (view: EditorView | null) => void;
    /** What references need from the page (read once); without it, no chips and no `[[` menu. */
    references?: ReferenceHost;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | null = null;
  /** The document once the editor is gone: a note left is saved after its editor is destroyed. */
  let lastDoc: Text | null = null;

  onMount(() => {
    const refs = untrack(() => referenceHost);
    view = createNoteEditor(host, {
      doc: untrack(() => value),
      label: untrack(() => label),
      placeholder: untrack(() => placeholder),
      onChange: () => onchange(),
      onBlur: () => onblur(),
      // The live preview only hands over web addresses (http and https), as `openExternal` does.
      openLink: (url) => void openExternal(url),
      // Above the default keymap, which binds Mod-i to "select parent syntax".
      extensions: [Prec.high(keymap.of(formatKeymap)), noteAutocomplete(refs), ...(refs ? [references(refs)] : [])],
    });
    // The app's discreet scrollbars, as the textarea had.
    view.scrollDOM.classList.add('scroll');
    onview?.(view);
    // A title changed (a note or a meeting was renamed, deleted…): the chips ask again. Not for
    // this note's own body save, which changes no title its chips show.
    const offs = refs
      ? [
          onEvent('steno://memos', (ev) => {
            if (ev.change === 'body' && ev.id !== null && ev.id === refs.selfId?.()) return;
            if (view) refreshReferences(view);
          }),
          onEvent('steno://meetings', () => view && refreshReferences(view)),
        ]
      : [];
    return () => {
      for (const off of offs) off();
      onview?.(null);
      lastDoc = view?.state.doc ?? null;
      view?.destroy();
      view = null;
    };
  });

  export function focus(): void {
    view?.focus();
  }

  /** Focuses the body with the caret at the end of the document. */
  export function focusEnd(): void {
    if (!view) return;
    view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    view.focus();
  }

  /** The body is the focused element, also while the window itself is in the background. */
  export function hasFocus(): boolean {
    return !!view && view.root.activeElement === view.contentDOM;
  }

  /** Writes the current title of each reference as its label; returns how many changed (`null`: the text moved meanwhile). */
  export async function updateTitles(): Promise<number | null> {
    const refs = untrack(() => referenceHost);
    return view && refs ? updateTitlesIn(view, refs.resolve) : 0;
  }

  /** The document, before the editor exists (`value`), while it does, and after it is destroyed. */
  function doc(): Text | string {
    return view?.state.doc ?? lastDoc ?? untrack(() => value);
  }

  /** The text now. Copies the whole document: call it when the text is needed, not at every change. */
  export function getValue(): string {
    return doc().toString();
  }

  /** The length of the text now, in characters, without copying it. */
  export function length(): number {
    return doc().length;
  }

  /**
   * Shows a text saved elsewhere, without reporting it as typed and without an undo step of its own:
   * only what differs changes, and the user's earlier edits can still be undone (`replaceDoc`).
   */
  export function setValue(text: string): void {
    if (view) replaceDoc(view, text);
  }
</script>

<div class="note-editor" bind:this={host}></div>

<style>
  .note-editor { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .note-editor :global(.cm-editor) { flex: 1; min-height: 0; }
  /* CodeMirror drops the browser's focus outline: the area shows the app's focus colour instead. */
  .note-editor:focus-within { outline: 2px solid var(--focus); outline-offset: -2px; }
</style>
