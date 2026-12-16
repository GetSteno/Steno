<script lang="ts">
  // The body of a note: the live-preview markdown editor (`lib/editor/`), with the formatting
  // shortcuts and the `/` menu. `value` is read once: later values come through `setValue`, so a
  // reload never moves the cursor of someone typing (the caller decides when to replace).
  import { onMount, untrack } from 'svelte';
  import { Prec } from '@codemirror/state';
  import { keymap, type EditorView } from '@codemirror/view';
  import { openExternal } from '../api';
  import { createNoteEditor, replaceDoc } from '../editor/noteEditor';
  import { formatKeymap } from '../editor/format';
  import { slashMenu } from '../editor/slashMenu';

  let {
    value,
    label,
    placeholder,
    onchange,
    onblur,
    onview,
  }: {
    value: string;
    label: string;
    placeholder: string;
    onchange: (text: string) => void;
    onblur: () => void;
    onview?: (view: EditorView | null) => void;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | null = null;

  onMount(() => {
    view = createNoteEditor(host, {
      doc: untrack(() => value),
      label: untrack(() => label),
      placeholder: untrack(() => placeholder),
      onChange: (text) => onchange(text),
      onBlur: () => onblur(),
      // The live preview only hands over https, http and mailto addresses; `openExternal` and
      // the app's opener permission let only web addresses through.
      openLink: (url) => void openExternal(url),
      // Above the default keymap, which binds Mod-i to "select parent syntax".
      extensions: [Prec.high(keymap.of(formatKeymap)), slashMenu()],
    });
    // The app's discreet scrollbars, as the textarea had.
    view.scrollDOM.classList.add('scroll');
    onview?.(view);
    return () => {
      onview?.(null);
      view?.destroy();
      view = null;
    };
  });

  export function focus(): void {
    view?.focus();
  }

  /** The body is the focused element, also while the window itself is in the background. */
  export function hasFocus(): boolean {
    return !!view && view.root.activeElement === view.contentDOM;
  }

  /** Replaces the text without reporting it as typed and without an undo step. */
  export function setValue(text: string): void {
    if (view && view.state.doc.toString() !== text) replaceDoc(view, text);
  }
</script>

<div class="note-editor" bind:this={host}></div>

<style>
  .note-editor { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .note-editor :global(.cm-editor) { flex: 1; min-height: 0; }
  /* CodeMirror drops the browser's focus outline: the area shows the app's focus colour instead. */
  .note-editor:focus-within { outline: 2px solid var(--focus); outline-offset: -2px; }
</style>
