// CodeMirror 6 editor for the body of a note. The document is the markdown text itself:
// nothing is converted, rendering is done by the live preview's decorations (`livePreview.ts`);
// other modules add theirs through `extensions`.
import { EditorState, Transaction, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { LanguageSupport } from '@codemirror/language';
import { markdownKeymap, markdownLanguage, pasteURLAsLink } from '@codemirror/lang-markdown';
import { livePreview } from './livePreview';

export type NoteEditorOptions = {
  doc: string;
  label: string;
  placeholder: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  openLink: (url: string) => void;
  extensions?: Extension[];
};

const theme = EditorView.theme({
  '&': {
    color: 'var(--text)',
    backgroundColor: 'var(--surface)',
    fontSize: 'var(--fs-body)',
    height: '100%',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { padding: '16px 28px 32px', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--text-3)' },
});

// Set while `replaceDoc` runs, so the change it makes is not reported.
const silent = new WeakSet<EditorView>();

export function createNoteEditor(parent: HTMLElement, o: NoteEditorOptions): EditorView {
  const view: EditorView = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.doc,
      extensions: [
        // Not `markdown()`: it pulls the HTML, CSS and JavaScript grammars into the bundle.
        new LanguageSupport(markdownLanguage, [pasteURLAsLink]),
        history(),
        keymap.of([
          ...markdownKeymap,
          { key: 'Tab', run: indentMore },
          { key: 'Shift-Tab', run: indentLess },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.lineWrapping,
        placeholder(o.placeholder),
        EditorView.contentAttributes.of({ 'aria-label': o.label, 'data-memo-body': '' }),
        theme,
        livePreview(o.openLink),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !silent.has(u.view)) o.onChange(u.state.doc.toString());
        }),
        EditorView.domEventHandlers({
          blur: () => {
            o.onBlur();
          },
        }),
        ...(o.extensions ?? []),
      ],
    }),
  });
  return view;
}

/** Replaces the whole document without reporting it and without an undo step. */
export function replaceDoc(view: EditorView, text: string): void {
  const head = Math.min(view.state.selection.main.head, text.length);
  silent.add(view);
  try {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: head },
      annotations: Transaction.addToHistory.of(false),
    });
  } finally {
    silent.delete(view);
  }
}
