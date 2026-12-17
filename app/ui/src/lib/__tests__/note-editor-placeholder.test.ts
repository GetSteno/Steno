// The note editor's placeholder (« Écrivez votre note… ») is never text of the editable DOM:
// an assistive tool inserting text through the macOS accessibility API (Voice Control, a text
// expander) made WebKit rewrite the empty line, and CodeMirror read the placeholder's text back
// into the note (`Essai MarieÉcrivez votre note…`).
import { afterEach, describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { createNoteEditor } from '../editor/noteEditor';

const PLACEHOLDER = 'Écrivez votre note…';
let view: EditorView | undefined;

function make(doc = ''): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  view = createNoteEditor(parent, {
    doc,
    label: 'Texte de la note',
    placeholder: PLACEHOLDER,
    onChange: () => {},
    onBlur: () => {},
    openLink: () => {},
  });
  return view;
}

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.innerHTML = '';
});

describe('note editor placeholder', () => {
  it('is shown on an empty note, outside the editable text', () => {
    const v = make();
    const shown = v.contentDOM.querySelector('.cm-placeholder');
    expect(shown).not.toBeNull();
    expect(shown?.getAttribute('data-placeholder')).toBe(PLACEHOLDER);
    expect(v.contentDOM.textContent).not.toContain(PLACEHOLDER);
    // Screen readers still get it.
    expect(v.contentDOM.getAttribute('aria-placeholder')).toBe(PLACEHOLDER);
  });

  it('goes away once there is text', () => {
    const v = make();
    v.dispatch({ changes: { from: 0, insert: 'a' } });
    expect(v.contentDOM.querySelector('.cm-placeholder')).toBeNull();
  });

  it('cannot be read back into the note when the empty line is rewritten outside CodeMirror', async () => {
    const v = make();
    // What WebKit's accessibility insertion did: the line's text replaced by a plain text node.
    const line = v.contentDOM.querySelector('.cm-line')!;
    line.textContent = 'Essai Marie' + line.textContent;
    // CodeMirror reads the DOM on its MutationObserver's callback (a microtask); flushing reads it now.
    (v as unknown as { observer: { flush(): void } }).observer.flush();
    expect(v.state.doc.toString()).toBe('Essai Marie');
  });
});
